/**
 * Apaga na Stripe e no Google o que já foi apagado aqui (R64-G, migração 20261124003391).
 *
 * O banco põe na fila só ids, antes de limpar a ficha. Cada linha sai da fila quando o serviço de fora CONFIRMA. O que não dá
 * para apagar agora espera, e o que falha é repetido e aparece para a plataforma: nada é dado por apagado sem resposta.
 *
 * Nada aqui vai para o log além de contagens e códigos.
 */
import { createHash } from "node:crypto";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { procurarPorMarcador } from "@/lib/clientes/google-contatos.server";
import { ambienteStripe, createStripeClient, type StripeEnv } from "@/lib/financeiro/stripe.server";
import { apagarContatoNoGoogle } from "@/lib/google/apagar-contato.server";
import { upsertEventForAppointment } from "@/lib/google/google-calendar.server";
import { logger } from "@/lib/infra/logger";
import { getCalendarTokenRow, getValidAccessToken } from "@/lib/quest/google-calendar-api.server";

/** A rotina é chamada a cada 10 min e tem 5 min para responder. */
const PRAZO_DA_RODADA_MS = 120_000;
const POR_RODADA = 100;
/** Cadastro com cobranças demais não prende a rodada: vira falha que a plataforma vê. */
const PRAZO_POR_CADASTRO_MS = 60_000;
/** A reserva do banco dura 10 min: apagar na Stripe termina, ou desiste, bem antes. */
const ESCRITA = { timeout: 15_000, maxNetworkRetries: 0 } as const;

type Linha = {
  id: string;
  reserva: string;
  tipo: string;
  referencia: string | null;
  shop_id: string | null;
  client_id: string | null;
  professional_id: string | null;
  conta: string | null;
  ambiente: string | null;
};
type Desfecho = { resultado: "feito" | "esperar" | "sem_acesso" | "repetir"; motivo?: string };

const FEITO: Desfecho = { resultado: "feito" };
const esperar = (motivo: string): Desfecho => ({ resultado: "esperar", motivo });
const repetir = (motivo: string): Desfecho => ({ resultado: "repetir", motivo });
const semAcesso = (motivo: string): Desfecho => ({ resultado: "sem_acesso", motivo });

const ASSINATURA_ENCERRADA = new Set(["canceled", "incomplete_expired"]);
const PAGAMENTO_EM_ANDAMENTO = new Set([
  "processing",
  "requires_action",
  "requires_capture",
  "requires_confirmation",
]);
const CONTESTACAO_ENCERRADA = new Set(["won", "lost", "warning_closed", "prevented"]);

/** Apagar o cadastro cancela assinatura na hora e tira o que se precisa para responder a um estorno ou contestação. */
async function oQueAindaCorre(stripe: Stripe, customer: string): Promise<string | null> {
  const prazo = Date.now() + PRAZO_POR_CADASTRO_MS;
  const noPrazo = () => {
    if (Date.now() > prazo) throw Object.assign(new Error(), { code: "cobrancas_demais" });
  };
  for await (const a of stripe.subscriptions.list({ customer, status: "all", limit: 100 })) {
    noPrazo();
    if (!ASSINATURA_ENCERRADA.has(a.status)) return "assinatura";
  }
  for await (const p of stripe.paymentIntents.list({ customer, limit: 100 })) {
    noPrazo();
    if (PAGAMENTO_EM_ANDAMENTO.has(p.status)) return "cobranca";
  }
  for await (const c of stripe.charges.list({ customer, limit: 100 })) {
    noPrazo();
    if (c.disputed) {
      for await (const d of stripe.disputes.list({ charge: c.id, limit: 100 })) {
        noPrazo();
        if (!CONTESTACAO_ENCERRADA.has(d.status)) return "contestacao";
      }
    }
    for await (const e of stripe.refunds.list({ charge: c.id, limit: 100 })) {
      noPrazo();
      if (e.status === "pending" || e.status === "requires_action") return "estorno";
    }
  }
  // lista vazia que demorou não passa pelos laços
  noPrazo();
  return null;
}

async function apagarNaStripe(l: Linha): Promise<Desfecho> {
  const id = l.referencia!;
  const stripe = createStripeClient((l.ambiente as StripeEnv | null) ?? ambienteStripe());
  // cadastro apagado continua consultável: "não existe" é conta ou ambiente errado, e vira falha, nunca "apagado"
  const cadastro = await stripe.customers.retrieve(id);
  if (cadastro.deleted) return FEITO;

  const dono = cadastro.metadata?.dz23_client_id;
  const loja = cadastro.metadata?.dz23_shop_id;
  if (l.tipo === "stripe_ficha" ? dono !== l.client_id || loja !== l.shop_id : dono) {
    return repetir("cadastro_nao_confere");
  }
  const corre = await oQueAindaCorre(stripe, id);
  if (corre) return esperar(corre);

  const uso = await supabaseAdmin.rpc("brizu_apagar_fora_em_uso", {
    _id: l.id,
    _reserva: l.reserva,
  });
  if (uso.error || typeof uso.data !== "boolean") return repetir("uso_nao_conferido");
  if (uso.data) return esperar("em_uso");

  const apagado = await stripe.customers.del(id, undefined, ESCRITA);
  return apagado.deleted === true ? FEITO : repetir("nao_confirmado");
}

/** O mesmo código de private.brizu_conta_em_codigo: a fila não guarda o e-mail. */
const contaEmCodigo = (email: string) =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

/** A conexão de quem atende, só se ainda é a da conta em que o dado está. */
async function conexaoDaConta(l: Linha) {
  const conexao = await getCalendarTokenRow(l.professional_id!, { estrito: true });
  const conta = conexao?.email ? contaEmCodigo(conexao.email) : null;
  return conexao && conta === l.conta ? conexao : null;
}

async function apagarContato(l: Linha): Promise<Desfecho> {
  const conexao = await conexaoDaConta(l);
  if (!conexao) return semAcesso("conexao_retirada");
  const acesso = await getValidAccessToken(l.professional_id!, {
    estrito: true,
    conexao: conexao.refresh_token_enc ?? undefined,
  });
  if (!acesso) return semAcesso("conexao_vencida");
  // o contato estava nascendo quando a ficha foi anonimizada: a marca do Brizu diz se ele chegou a existir
  const contato =
    l.referencia ?? (await procurarPorMarcador(acesso, l.client_id!))?.resourceName ?? null;
  if (!contato) return FEITO;
  const falha = await apagarContatoNoGoogle(acesso, contato);
  return falha ? repetir(falha) : FEITO;
}

/** O evento fica, porque é o registro do horário: regravado a partir da ficha já anonimizada, sem nome nem telefone. */
async function limparEvento(l: Linha): Promise<Desfecho> {
  if (!(await conexaoDaConta(l))) return semAcesso("conexao_retirada");
  const r = await upsertEventForAppointment(l.referencia!, l.shop_id!);
  if (r.ok) return FEITO;
  if (r.reason === "no_token") return semAcesso("conexao_retirada");
  return repetir(r.reason ?? "evento");
}

async function apagar(l: Linha): Promise<Desfecho> {
  try {
    if (l.tipo === "google_contato") return await apagarContato(l);
    if (l.tipo === "google_evento") return await limparEvento(l);
    return await apagarNaStripe(l);
  } catch (e) {
    // só código: a mensagem de fora pode citar dado de quem paga
    const { code, type, name } = e as { code?: string; type?: string; name?: string };
    // a chave da Stripe foi trocada, venceu ou perdeu a permissão: continua tentando, porque volta sozinho quando for refeita
    if (type === "StripeAuthenticationError" || type === "StripePermissionError") {
      logger.warn("[apagar-fora] Stripe recusou o acesso", { codigo: code ?? type });
      return repetir("stripe_acesso_recusado");
    }
    return repetir(code ?? type ?? name ?? "falha");
  }
}

export type SituacaoDeFora = {
  stripe_ligada: boolean;
  google_ligada: boolean;
  na_fila: number;
  esperando: number;
  com_falha: number;
  sem_acesso: number;
};

export async function apagarForaDoBrizu(): Promise<SituacaoDeFora & { apagados: number }> {
  const { data, error } = await supabaseAdmin.rpc("brizu_reservar_apagar_fora", {
    _limite: POR_RODADA,
  });
  if (error) throw new Error("apagar_fora_fila_nao_lida");
  const prazo = Date.now() + PRAZO_DA_RODADA_MS;
  let apagados = 0;
  for (const linha of (data ?? []) as Linha[]) {
    // as que sobrarem voltam sozinhas quando a reserva vencer
    if (Date.now() > prazo) break;
    const { resultado, motivo } = await apagar(linha);
    const baixa = await supabaseAdmin.rpc("brizu_concluir_apagar_fora", {
      _id: linha.id,
      _reserva: linha.reserva,
      _resultado: resultado,
      ...(motivo ? { _motivo: motivo } : {}),
    });
    // sem a baixa, a linha volta em 10 min: apagar de novo o que já saiu é seguro
    if (baixa.error)
      logger.warn("[apagar-fora] baixa não registrada", { codigo: baixa.error.code });
    else if (resultado === "feito") apagados++;
    else logger.warn("[apagar-fora] não apagou", { tipo: linha.tipo, resultado, motivo });
  }
  const situacao = await supabaseAdmin.rpc("brizu_situacao_apagar_fora").maybeSingle();
  if (situacao.error || !situacao.data) throw new Error("apagar_fora_situacao_nao_lida");
  return { apagados, ...situacao.data };
}
