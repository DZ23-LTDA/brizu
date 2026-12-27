/**
 * Contestação de pagamento da cobrança do cliente final (20261124003310): webhook charge.dispute.* e
 * varredura. A situação vem SEMPRE da leitura da Stripe, com a hora em que ela começou: evento repetido ou fora
 * de ordem não muda nada (brizu_registrar_contestacao). Nada aqui mexe no livro: na cobrança de destino a Stripe
 * debita a plataforma, e o repasse do estabelecimento só volta se for revertido.
 *
 * O motivo do banco e os dados do cartão ficam na Stripe: não vão para o banco, o alerta nem o log.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { buscarUmaVezPorHora } from "@/lib/financeiro/busca-por-hora.server";
import { alertar } from "@/lib/financeiro/cobranca-cliente-webhook.server";
import { logger } from "@/lib/infra/logger";

const EVENTOS_CONTESTACAO = [
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
] as const;

/** O que a plataforma precisa ver: é ela quem responde ao banco. */
const COM_ALERTA = new Set(["consulta", "aberta", "perdida"]);

/** Por passada: cada uma é uma chamada à Stripe, e a varredura roda a cada minuto. */
const POR_PASSADA = 20;

/** O estabelecimento manda as provas até 3 dias antes; daí em diante a plataforma responde com o que tem, ou aceita. */
const ANTECEDENCIA_MS = 3 * 24 * 60 * 60 * 1000;

type StripeDaContestacao = Pick<Stripe, "disputes" | "paymentIntents">;

const idDe = (ref: string | { id: string } | null | undefined) =>
  typeof ref === "string" ? ref : (ref?.id ?? null);
const dataDe = (segundos: number) => new Date(segundos * 1000).toISOString();
/** O gerador de tipos marca todo argumento como não nulo; estes aceitam NULL no SQL. */
const nuloNoSql = (v: string | null) => v as string;

/**
 * Grava a contestação como a Stripe a devolveu numa leitura que começou em `lidaEm`. Devolve false se a cobrança
 * não é do Brizu. Lança em falha transitória, também quando o pagamento ainda não foi confirmado aqui.
 */
async function registrar(
  stripe: StripeDaContestacao,
  d: Stripe.Dispute,
  lidaEm: string,
): Promise<boolean> {
  const pi = idDe(d.payment_intent);
  const { data, error } = await supabaseAdmin.rpc("brizu_registrar_contestacao", {
    _stripe_dispute_id: d.id,
    _payment_intent: nuloNoSql(pi),
    _charge: nuloNoSql(idDe(d.charge)),
    _amount_cents: d.amount,
    _stripe_status: d.status,
    _prazo: nuloNoSql(d.evidence_details?.due_by ? dataDe(d.evidence_details.due_by) : null),
    _aberta_em: dataDe(d.created),
    _lida_em: lidaEm,
  });
  if (error) throw new Error(`CONTESTACAO_GRAVACAO_FALHOU:${error.message}`);
  const linha = data?.[0];
  if (!linha) {
    // sem pagamento: ou não é do Brizu (assinatura), ou a confirmação dele ainda não chegou
    if (!pi) return false;
    const dono = (await stripe.paymentIntents.retrieve(pi)).metadata?.brizu_pagamento;
    if (dono) throw new Error(`CONTESTACAO_SEM_PAGAMENTO:${dono}`);
    return false;
  }
  const provasEnviadas = (d.evidence_details?.submission_count ?? 0) > 0;
  // o saldo das tarifas: a Stripe pode devolver a dela quando a contestação é ganha
  const lancamentos = d.balance_transactions ?? [];
  const tarifa = lancamentos.length
    ? Math.max(
        0,
        lancamentos.reduce((soma, b) => soma + b.fee, 0),
      )
    : null;
  if (tarifa !== null || provasEnviadas) {
    const { error: e } = await supabaseAdmin.rpc("brizu_anotar_contestacao", {
      _stripe_dispute_id: d.id,
      _tarifa_cents: tarifa as number,
      _provas_enviadas: provasEnviadas,
    });
    if (e) throw new Error(`CONTESTACAO_ANOTACAO_FALHOU:${e.message}`);
  }
  const prazo = d.evidence_details?.due_by ? dataDe(d.evidence_details.due_by) : null;
  // a chave é a contestação e o motivo: vários eventos (e a varredura) dão um alerta só
  const avisar = (motivo: string) =>
    alertar({ id: d.id, type: "charge.dispute" }, motivo, {
      shopId: linha.loja_id,
      pagamento: linha.pagamento_id,
      detalhe: { contestacao: d.id, valor: d.amount, prazo },
    });
  if (COM_ALERTA.has(linha.situacao)) await avisar(`contestacao_${linha.situacao}`);
  const falta = prazo ? Date.parse(prazo) - Date.parse(lidaEm) : 0;
  if (
    falta > 0 &&
    falta <= ANTECEDENCIA_MS &&
    !provasEnviadas &&
    d.status.endsWith("needs_response")
  )
    await avisar("contestacao_prazo_proximo");
  return true;
}

async function reler(stripe: StripeDaContestacao, id: string): Promise<boolean> {
  const lidaEm = new Date().toISOString();
  return registrar(stripe, await stripe.disputes.retrieve(id), lidaEm);
}

/** Devolve `false` se o evento não é de contestação ou se a cobrança não é do Brizu. */
export async function tratarEventoContestacao(
  evento: Stripe.Event,
  stripe: () => StripeDaContestacao,
): Promise<boolean> {
  if (!(EVENTOS_CONTESTACAO as readonly string[]).includes(evento.type)) return false;
  if (evento.account) return false; // evento de subconta: a contestação da cobrança de destino é da plataforma
  return reler(stripe(), (evento.data.object as Stripe.Dispute).id);
}

/**
 * Cobre o webhook perdido: uma vez por hora procura as contestações novas, e a cada passada relê as que o banco
 * pede. Uma que falha não impede as outras: ela volta na próxima vez do rodízio.
 */
export async function conferirContestacoes(
  stripe: StripeDaContestacao,
  agora: number,
  manter: () => Promise<boolean>,
): Promise<{ conferidas: number; falhas: number }> {
  const r = { conferidas: 0, falhas: 0 };
  const tentar = async (id: string, passo: () => Promise<boolean>) => {
    try {
      if (await passo()) r.conferidas++;
    } catch (e) {
      r.falhas++;
      logger.error("[contestacao] conferência falhou", undefined, {
        contestacao: id,
        erro: (e as Error).message,
      });
    }
  };

  const lidaEm = new Date().toISOString();
  r.falhas += await buscarUmaVezPorHora({
    trava: "contestacoes-novas",
    agora,
    manter,
    listar: (gte) => stripe.disputes.list({ created: { gte }, limit: 100 }),
    tratar: (d) => tentar(d.id, () => registrar(stripe, d, lidaEm)),
  });

  const { data: ids, error } = await supabaseAdmin.rpc("brizu_contestacoes_a_conferir", {
    _limite: POR_PASSADA,
  });
  if (error) r.falhas++;
  for (const id of ids ?? []) {
    if (!(await manter())) break;
    await tentar(id, () => reler(stripe, id));
  }
  return r;
}
