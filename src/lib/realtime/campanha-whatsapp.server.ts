// SERVER-ONLY. Entrega de um destinatário de campanha de WhatsApp pelo outbox
// (evento WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED, enfileirado por
// dz23_start_whatsapp_campaign). Cada passo é uma RPC do banco que confere o
// escopo e o estado; o envio passa pela trava durável do hub (externalId).
//
// Ordem:
//   1. preflight (`dz23_begin_whatsapp_campaign_delivery`, só conferência):
//      confere o consentimento de marketing AGORA; quem revogou (opt-out) vira
//      'skipped' no banco e nada é enviado;
//   2. ritmo por loja (`rate_limit_check`): acima do limite, o evento é
//      ESTACIONADO (volta mais tarde, sem gastar tentativa);
//   3. início (`dz23_begin_...`, de verdade): confere o consentimento de novo,
//      exige o claim do outbox e marca o início do envio (uma vez só);
//   4. envio pelo hub com externalId `campaign-recipient:<id>` e sem
//      retentativa interna;
//   5. recibo -> ack; nada saiu -> devolve à fila (nova tentativa; no teto, o
//      destinatário falha); desfecho incerto -> uncertain (o outbox mantém o
//      evento em PROCESSING; a reconciliação do lote fecha pela trava do hub).
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { oferta } from "@/lib/atendimento/finalidade-do-envio";
import { OutboxDeliveryUncertainError } from "./delivery-uncertain.server";
import { OutboxAdiarEntregaError, OutboxEstacionarError } from "./adiar-entrega.server";

/** Limite de envios de campanha por loja por minuto (protege o número da loja). */
export const CAMPANHA_ENVIOS_POR_MINUTO = 20;

export type EventoDeCampanha = {
  id: string;
  tenant_id: string;
  aggregate_id: string;
  claim_token?: string | null;
  payload: Record<string, unknown>;
};

type RpcSolto = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
const rpc = (fn: string, args: Record<string, unknown>) =>
  (supabaseAdmin.rpc as unknown as RpcSolto).call(supabaseAdmin, fn, args);

/** Gravação de desfecho com uma segunda tentativa (queda passageira do banco).
 * Se ainda falhar, a reconciliação do lote fecha pela trava do hub. */
async function gravarDesfecho(fn: string, args: Record<string, unknown>) {
  const r = await rpc(fn, args);
  return r.error ? rpc(fn, args) : r;
}

const primeira = <T>(data: unknown): T | null =>
  ((Array.isArray(data) ? data[0] : data) as T | null | undefined) ?? null;

type Inicio = { shop_id: string; phone: string; message: string };

export async function entregarCampanha(event: EventoDeCampanha): Promise<void> {
  const p = event.payload as { shop_id?: string; recipient_id?: string };
  if (!p.shop_id || p.shop_id !== event.tenant_id || p.recipient_id !== event.aggregate_id) {
    throw new Error("outbox_shop_scope_mismatch");
  }
  if (!event.claim_token) throw new Error("campaign_claim_token_missing");
  const base = {
    _recipient_id: event.aggregate_id,
    _outbox_event_id: event.id,
    _claim_token: event.claim_token,
  };

  // 1) preflight: consentimento conferido agora; revogado vira 'skipped'
  const pre = await rpc("dz23_begin_whatsapp_campaign_delivery", {
    ...base,
    _preflight_only: true,
  });
  if (pre.error) throw new Error("campaign_preflight_failed");
  if (!primeira<Inicio>(pre.data)) return; // pulado ou já resolvido: nada a enviar

  // 2) ritmo por loja: acima do limite, estaciona (sem gastar tentativa)
  const ritmo = await rpc("rate_limit_check", {
    _key: `whatsapp-campanha:${event.tenant_id}`,
    _limit: CAMPANHA_ENVIOS_POR_MINUTO,
    _window_seconds: 60,
  });
  if (ritmo.error) throw new Error("campaign_rate_limit_failed");
  const vez = primeira<{ allowed?: boolean; retry_after?: number }>(ritmo.data);
  if (vez?.allowed !== true) {
    const esperaMs = Math.max(5, Number(vez?.retry_after ?? 60)) * 1000;
    throw new OutboxEstacionarError("campaign_rate_limited", esperaMs);
  }

  // 3) início de verdade: consentimento de novo, claim do outbox, uma vez só
  const inicio = await rpc("dz23_begin_whatsapp_campaign_delivery", {
    ...base,
    _preflight_only: false,
  });
  if (inicio.error) {
    // o início pode ter sido gravado e só a resposta se perdido: limpa o início
    // (nada saiu ainda) para a retentativa poder começar de novo
    const volta = await gravarDesfecho("brizu_campanha_devolver_a_fila", {
      _recipient_id: event.aggregate_id,
      _outbox_event_id: event.id,
      _motivo: "campaign_begin_failed",
    });
    // sem conseguir gravar a devolução, o início pode ter ficado gravado: o
    // evento fica em PROCESSING (incerto) e a reconciliação resolve
    if (volta.error) throw new OutboxDeliveryUncertainError("campaign_begin_not_cleared");
    throw new Error("campaign_begin_failed");
  }
  const alvo = primeira<Inicio>(inicio.data);
  if (!alvo) return; // revogou entre o preflight e o início: 'skipped', nada sai
  if (alvo.shop_id !== event.tenant_id) {
    // nunca acontece (o banco filtra pela loja); se acontecer, não envia
    await rpc("dz23_fail_whatsapp_campaign_delivery", {
      _recipient_id: event.aggregate_id,
      _outbox_event_id: event.id,
      _reason: "campaign_shop_mismatch",
    });
    return;
  }

  // a ficha guarda a forma nacional (F23, 20261124002390): o 55 é posto no envio
  const destino = paraEnvioWhatsApp(alvo.phone);
  if (!destino) {
    await rpc("dz23_fail_whatsapp_campaign_delivery", {
      _recipient_id: event.aggregate_id,
      _outbox_event_id: event.id,
      _reason: "telefone_invalido",
    });
    return;
  }

  // a oferta é conferida de novo NO ENVIO (portão do hub, F27-10): precisa do
  // cliente da linha da campanha; sem ele, nada sai
  const { data: linha, error: linhaErro } = await supabaseAdmin
    .from("whatsapp_campaign_recipients")
    .select("client_id")
    .eq("id", event.aggregate_id)
    .eq("shop_id", event.tenant_id)
    .maybeSingle();
  if (linhaErro) {
    const volta = await gravarDesfecho("brizu_campanha_devolver_a_fila", {
      _recipient_id: event.aggregate_id,
      _outbox_event_id: event.id,
      _motivo: "campaign_recipient_read_failed",
    });
    if (volta.error) throw new OutboxDeliveryUncertainError("campaign_requeue_not_recorded");
    if (primeira<string>(volta.data) === "devolvido") {
      throw new OutboxAdiarEntregaError("campaign_recipient_read_failed", 60_000);
    }
    return;
  }
  if (!linha?.client_id) {
    await rpc("dz23_fail_whatsapp_campaign_delivery", {
      _recipient_id: event.aggregate_id,
      _outbox_event_id: event.id,
      _reason: "campaign_client_missing",
    });
    return;
  }

  // 4) envio pela trava durável do hub
  const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
  let recibo: string | undefined;
  try {
    const r = await sendText({
      shopId: event.tenant_id,
      to: destino,
      text: alvo.message,
      externalId: `campaign-recipient:${event.aggregate_id}`,
      deliveryRetries: 0,
      finalidade: oferta(linha.client_id),
    });
    recibo = r.id;
  } catch (e) {
    if (e instanceof OutboxDeliveryUncertainError) {
      // pode ter saído: nunca reenviar; o banco marca para a reconciliação
      // (com segunda tentativa; se ainda falhar, o evento segue em PROCESSING
      // e a reconciliação resolve pela trava)
      const marca = await gravarDesfecho("dz23_mark_whatsapp_campaign_delivery_uncertain", {
        _recipient_id: event.aggregate_id,
        _outbox_event_id: event.id,
        _reason: e.message,
      });
      if (marca.error) throw new OutboxDeliveryUncertainError("campaign_uncertain_not_recorded");
      throw e;
    }
    // nada saiu (recusa, limite, trava indisponível, número desconectado):
    // devolve à fila — limpa o início e o outbox tenta de novo mais tarde; no
    // teto de tentativas, o destinatário falha e a campanha segue
    const motivo = e instanceof Error ? e.message : "campaign_delivery_failed";
    const volta = await gravarDesfecho("brizu_campanha_devolver_a_fila", {
      _recipient_id: event.aggregate_id,
      _outbox_event_id: event.id,
      _motivo: motivo,
    });
    if (volta.error) throw new OutboxDeliveryUncertainError("campaign_requeue_not_recorded");
    if (primeira<string>(volta.data) === "devolvido") {
      throw new OutboxAdiarEntregaError(motivo, 60_000);
    }
    return; // 'falhou' (teto) ou 'nada' (já resolvido): o evento se fecha
  }
  if (!recibo) {
    await rpc("dz23_mark_whatsapp_campaign_delivery_uncertain", {
      _recipient_id: event.aggregate_id,
      _outbox_event_id: event.id,
      _reason: "campaign_receipt_missing",
    });
    throw new OutboxDeliveryUncertainError("campaign_receipt_missing");
  }

  // 5) recibo gravado (se falhar duas vezes: incerto, e a reconciliação do lote
  // fecha pelo recibo da trava do hub, sem novo POST)
  const ack = await gravarDesfecho("dz23_ack_whatsapp_campaign_delivery", {
    _recipient_id: event.aggregate_id,
    _outbox_event_id: event.id,
    _external_id: recibo,
  });
  if (ack.error) throw new OutboxDeliveryUncertainError("campaign_ack_failed");
}
