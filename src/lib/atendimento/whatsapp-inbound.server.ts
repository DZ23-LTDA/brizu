import { createSofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { fichaAConferirDesde } from "@/lib/atendimento/ficha-a-conferir.server";
import { fichaPeloWhatsApp } from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { ehPedidoDeSair } from "@/lib/atendimento/pedido-de-sair";
import { receberProvaDoNumero } from "@/lib/atendimento/prova-do-numero.server";
import { lerTodasAsPaginas } from "@/lib/comum/leitura-paginada";
import { telefoneNacional } from "@/lib/comum/phone";

export async function processWhatsAppInbound(payload: {
  /**
   * A loja já resolvida no banco por quem autenticou a entrega (o webhook da
   * Meta, pelo phone_number_id). Quando vem, é a única autoridade: não se
   * procura loja pelo telefone de destino.
   */
  shop_id?: string;
  from: string;
  to: string;
  contact_name?: string | null;
  body?: string | null;
  media_url?: string | null;
  media_type?: string | null;
  external_id: string;
}) {
  const tracer = createSofiaTracer({ context: "whatsapp_inbound_processor" });

  const phoneRaw = payload.from.replace(/\D/g, "");
  // o remetente fica como veio, com o DDI: nada de 55 posto por tamanho, que
  // inventava um número do Brasil para estrangeiro (F23, 20261124002390)
  const phone = phoneRaw;
  const toDigits = payload.to.replace(/\D/g, "");

  // informado é autoridade; informado e vazio é erro (nunca cai na busca pelo telefone)
  if (payload.shop_id !== undefined && !payload.shop_id.trim()) {
    tracer.emit("whatsapp_inbound_failed", { reason: "shop_not_found", recipient: toDigits });
    return { error: "shop_not_found", ok: false };
  }
  let shopId = payload.shop_id ?? null;
  if (!shopId) {
    // Sem loja resolvida por quem autenticou: procura pelo telefone de destino, na forma nacional inteira
    // (só o final do número confundia o mesmo celular em dois DDDs, e destino sem dígito casava com qualquer loja)
    const destino = telefoneNacional(payload.to);
    if (destino) {
      // em páginas: o PostgREST corta a resposta em silêncio, e loja fora do corte viraria "não encontrada"
      const leitura = await lerTodasAsPaginas<{ id: string; phone: string | null }>(
        (depoisDe, tamanho) => {
          const conectadas = supabaseAdmin
            .from("shops")
            .select("id, phone")
            .not("phone", "is", null)
            .eq("whatsapp_status", "connected")
            .order("id")
            .limit(tamanho);
          return depoisDe ? conectadas.gt("id", depoisDe.id) : conectadas;
        },
      );
      if (leitura.tipo !== "ok") {
        const erro = leitura.tipo === "erro" ? (leitura.erro as { message?: string } | null) : null;
        tracer.emit("whatsapp_inbound_failed", {
          reason: "shop_lookup_failed",
          error: erro?.message,
        });
        return { error: "shop_lookup_failed", ok: false };
      }
      // duas lojas com o mesmo número: nenhuma recebe, em vez de uma por sorte
      const donas = leitura.linhas.filter((s) => telefoneNacional(s.phone) === destino);
      if (donas.length === 1) shopId = donas[0]!.id;
    }
  }

  if (!shopId) {
    tracer.emit("whatsapp_inbound_failed", { reason: "shop_not_found", recipient: toDigits });
    return { error: "shop_not_found", ok: false };
  }

  // Link client: a ficha do remetente pela regra única do banco (F23,
  // 20261124002390: só 55 + número do Brasil; nada se ambíguo com ficha
  // estrangeira; o motivo de não achar fica registrado sem o número)
  const { ficha: client } = await fichaPeloWhatsApp(shopId, phoneRaw);
  // número parado: o nome da ficha não vira o nome da conversa (3279)
  const aConferir = await fichaAConferirDesde(client?.id ?? null);
  const nomeDaFicha = aConferir ? null : client?.name;

  // Idempotent conversation upsert
  const { data: conv, error: convErr } = await supabaseAdmin
    .from("whatsapp_conversations")
    .upsert(
      {
        shop_id: shopId,
        phone,
        client_id: client?.id ?? null,
        contact_name: payload.contact_name ?? nomeDaFicha ?? phone,
        status: "open",
      },
      { onConflict: "shop_id, phone" },
    )
    .select("id")
    .single();

  if (convErr || !conv) {
    tracer.emit("whatsapp_inbound_failed", {
      reason: "conversation_failed",
      error: convErr?.message,
    });
    return { error: "conversation_failed", detail: convErr?.message, ok: false };
  }

  // Idempotent message insert using UNIQUE(shop_id, external_id)
  const { error: msgErr } = await supabaseAdmin.from("whatsapp_messages").upsert(
    {
      conversation_id: conv.id,
      shop_id: shopId,
      direction: "inbound",
      body: payload.body ?? null,
      media_url: payload.media_url ?? null,
      media_type: payload.media_type ?? null,
      external_id: payload.external_id,
      status: "delivered",
    },
    { onConflict: "shop_id, external_id" },
  );

  if (msgErr) {
    tracer.emit("whatsapp_inbound_failed", {
      reason: "message_insert_failed",
      error: msgErr.message,
    });
    return { error: msgErr.message, ok: false };
  }

  // 3448: a confirmação do número pedida pela página. Falhou, o erro sobe e a Meta entrega de novo
  const ehProva =
    !payload.media_type && (await receberProvaDoNumero(shopId, payload.body, phoneRaw || null));

  // SAIR (F27-9). Se a gravação falhar, o erro sobe: a Meta reentrega e o
  // pedido não se perde
  if (!payload.media_type && ehPedidoDeSair(payload.body)) {
    const { registrarSaida, responderSaida } =
      await import("@/lib/atendimento/sair-das-ofertas.server");
    const saida = await registrarSaida(shopId, phoneRaw);
    await responderSaida({
      shopId,
      phone,
      conversationId: conv.id,
      mensagemId: payload.external_id,
      saida,
    });
  } else if (!payload.media_type && !ehProva) {
    // a regra de resposta automática do estabelecimento (3645); a Sofia não atende por este caminho. O banco confere a conversa, o plano e
    // o bloqueio, e põe na fila uma vez por mensagem: falhou, a Meta entrega de novo sem repetir
    const { error } = await supabaseAdmin.rpc("brizu_resposta_automatica", {
      _shop_id: shopId,
      _external_id: payload.external_id,
    });
    if (error) throw new Error(`resposta_automatica: ${error.code}`);
  }

  tracer.emit("whatsapp_inbound_processed", { shopId, phone, externalId: payload.external_id });

  return { ok: true };
}
