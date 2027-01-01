/**
 * Devolução de mensalidade já paga, pedida pela plataforma. O dinheiro sai da conta dela na Stripe.
 *
 * Ordem: confere tudo na Stripe, reserva no banco, manda para a Stripe com o id da reserva como chave de repetição e só
 * mexe no plano depois que ela confirma. Sem resposta, a reserva fica em conferência e a rotina de 10 minutos descobre o
 * que houve; nunca se cria outra no lugar. O estado vem sempre da consulta à Stripe, nunca do corpo do aviso.
 */
import type Stripe from "stripe";
import { formatBRLCents } from "@/data/stripe-catalog";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import {
  oQueContinua,
  PIX_EM_PARTE,
  REGISTRO_DO_DESFEITO,
  avisarPessoa,
  registrarDevolucaoQueFalhou,
} from "@/lib/financeiro/billing/aviso-pagamento-desfeito.server";
import { textoDoRamo, type TextoDoRamo } from "@/lib/loja/ramos";
import {
  MARCA_DA_DEVOLUCAO,
  estornoNaoSaiu,
  idDe,
  reservaDoEstorno,
  type Devolucao,
} from "@/lib/financeiro/billing/devolucoes-registradas.server";
import { ehProporcional } from "@/lib/financeiro/billing/pagamento-desfeito.server";
import { sincronizarAssinatura } from "@/lib/financeiro/billing/sincronizar-assinatura.server";
import { ambienteStripe, createStripeClient, type StripeEnv } from "@/lib/financeiro/stripe.server";
import { logger } from "@/lib/infra/logger";
import type {
  DevolucaoFeita,
  EscolhaDoPlano,
  FaturaDoPlano,
  MensalidadesDaLoja,
  RespostaDaDevolucao,
} from "@/lib/plataforma/devolucao-do-plano";
import { comAuditoriaAntes } from "@/lib/plataforma/platform-audit.server";

const ASSINATURAS = 5;
const FATURAS = 12;
/** O Banco Central aceita devolver um Pix por até 90 dias. */
const PIX_DIAS = 90;
const DIA_MS = 86_400_000;
const ESCRITA = { timeout: 15_000, maxNetworkRetries: 0 } as const;
/** Passado isto, o pedido à Stripe já não está no ar: se ela não o tem, ele não existiu. */
const SEM_RESPOSTA_MS = 10 * 60_000;
const AVISO_PARADO_MS = 15 * 60_000;
const AVISO_ATE_MS = 7 * DIA_MS;
const POR_RODADA = 50;

/** Contestação que segura o pagamento, ou que já o levou. Consulta do banco emissor (`warning_*`) ainda não segura. */
const CONTESTACAO_IMPEDE = new Set(["needs_response", "under_review", "lost"]);

class Recusa extends Error {}

const viva = (s: Stripe.Subscription) => ["active", "trialing", "past_due"].includes(s.status);
const iso = (segundos: number) => new Date(segundos * 1000).toISOString();
const codigoDoErro = (e: unknown) => {
  const { code, type, message } = e as { code?: string; type?: string; message?: string };
  if (type) return code ?? type;
  // só código nosso: uma mensagem livre pode citar dado de quem paga
  return message && /^[A-Za-z_]{1,60}$/.test(message) ? message : "erro";
};

type Lida = FaturaDoPlano & { assinatura: string; pagamento: string | null };

async function contestacaoImpede(stripe: Stripe, cobranca: Stripe.Charge): Promise<boolean> {
  if (!cobranca.disputed) return false;
  for await (const d of stripe.disputes.list({ charge: cobranca.id, limit: 100 })) {
    if (CONTESTACAO_IMPEDE.has(d.status)) return true;
  }
  return false;
}

async function cobrancaDaFatura(
  stripe: Stripe,
  fatura: string,
): Promise<{ pagamento: string; cobranca: Stripe.Charge } | null> {
  const pagamentos: (string | null)[] = [];
  for await (const p of stripe.invoicePayments.list({
    invoice: fatura,
    status: "paid",
    limit: 100,
  })) {
    pagamentos.push(idDe(p.payment.payment_intent));
  }
  const pagamento = pagamentos[0];
  if (pagamentos.length !== 1 || !pagamento) return null;
  const pi = await stripe.paymentIntents.retrieve(pagamento, { expand: ["latest_charge"] });
  return typeof pi.latest_charge === "object" && pi.latest_charge
    ? { pagamento, cobranca: pi.latest_charge }
    : null;
}

async function lerFatura(
  stripe: Stripe,
  sub: Stripe.Subscription,
  f: Stripe.Invoice,
): Promise<Lida> {
  const linhas = f.lines.data;
  const linha = linhas.find((l) => !ehProporcional(l)) ?? linhas[0];
  const inicio = linha?.period.start ?? f.created;
  const fim = linha?.period.end ?? f.created;
  const agora = Date.now() / 1000;
  const atual = viva(sub) && inicio <= agora && fim > agora;
  const lida: Lida = {
    id: f.id!,
    assinatura: sub.id,
    pagamento: null,
    pagaEm: iso(f.status_transitions?.paid_at ?? f.created),
    inicio: iso(inicio),
    fim: iso(fim),
    pagoCentavos: f.amount_paid,
    devolvidoCentavos: 0,
    meio: null,
    atual,
    escolhas: [],
    bloqueio: null,
  };
  if (f.currency !== "brl") return { ...lida, bloqueio: "A fatura não está em reais." };
  const paga = await cobrancaDaFatura(stripe, f.id!);
  if (!paga) {
    return {
      ...lida,
      bloqueio: "Paga por mais de um meio ou sem cobrança. Devolva pelo painel da Stripe.",
    };
  }
  const { cobranca } = paga;
  Object.assign(lida, {
    pagamento: paga.pagamento,
    pagoCentavos: cobranca.amount_captured,
    devolvidoCentavos: cobranca.amount_refunded,
    meio: cobranca.payment_method_details?.type ?? null,
  });
  if (cobranca.amount_refunded >= cobranca.amount_captured) {
    return { ...lida, bloqueio: "Já devolvida por inteiro." };
  }
  if (await contestacaoImpede(stripe, cobranca)) {
    return {
      ...lida,
      bloqueio: "Contestada no banco do cartão. Com contestação não dá para devolver por aqui.",
    };
  }
  const escolhas: EscolhaDoPlano[] = !viva(sub)
    ? ["manter"]
    : atual
      ? ["encerrar", "fim_do_periodo", "manter"]
      : ["fim_do_periodo", "manter"];
  return { ...lida, escolhas };
}

function oQueFazer(d: Devolucao): string | null {
  switch (d.situacao) {
    case "reservada":
      return "A Stripe ainda não respondeu. Não peça de novo: o sistema confere sozinho a cada 10 minutos.";
    case "pendente":
      return "A Stripe aceitou e está processando. Se faltar saldo na conta da plataforma, ela espera entrar. O plano só muda quando ela confirmar.";
    case "falhou":
      return `${textoDaFalha(d.erro)} O dinheiro deste pedido não chegou a quem pagou. Resolva a causa e faça um pedido novo, ou combine outro meio.`;
    default:
      if (d.plano_em) return null;
      return `O dinheiro voltou; falta ${d.escolha === "encerrar" ? "encerrar o plano" : "desligar a renovação"}. O sistema tenta de novo a cada 10 minutos. Se não puder esperar, faça isso na assinatura, no painel da Stripe.`;
  }
}

function textoDaFalha(erro: string | null): string {
  switch (erro) {
    case "contestacao":
    case "charge_disputed":
      return "O pagamento foi contestado no banco do cartão.";
    case "charge_already_refunded":
      return "Este pagamento já tinha sido devolvido.";
    case "balance_insufficient":
    case "insufficient_funds":
      return "Falta saldo na conta da plataforma na Stripe.";
    case "nao_criada":
      return "O pedido não chegou à Stripe.";
    case "lost_or_stolen_card":
    case "expired_or_canceled_card":
      return "O cartão de quem pagou não aceita mais devolução.";
    default:
      return `A Stripe recusou a devolução${erro ? ` (${erro})` : ""}.`;
  }
}

const paraATela = (d: Devolucao): DevolucaoFeita => ({
  id: d.id,
  fatura: d.fatura,
  valorCentavos: d.valor_cents,
  motivo: d.motivo,
  em: d.created_at,
  escolha: d.escolha as EscolhaDoPlano,
  situacao: d.situacao,
  oQueFazer: oQueFazer(d),
});

export async function lerMensalidades(shopId: string): Promise<MensalidadesDaLoja> {
  const ambiente = ambienteStripe();
  const [assinaturas, devolucoes, pix, emParte, horarios] = await Promise.all([
    supabaseAdmin
      .from("stripe_subscriptions")
      .select("stripe_subscription_id")
      .eq("shop_id", shopId)
      .eq("environment", ambiente)
      .order("created_at", { ascending: false })
      .limit(ASSINATURAS + 1),
    supabaseAdmin
      .from("brizu_devolucoes_do_plano")
      .select("*")
      .eq("shop_id", shopId)
      .order("created_at", { ascending: false })
      .limit(100),
    supabaseAdmin
      .from("pix_charges")
      .select("id, amount_cents, paid_at, status")
      .eq("shop_id", shopId)
      .in("status", ["paid", "refunded"])
      .gte("paid_at", new Date(Date.now() - PIX_DIAS * DIA_MS).toISOString())
      .order("paid_at", { ascending: false }),
    supabaseAdmin
      .from("payment_provider_events")
      .select("event_id, raw_payload")
      .eq("provider", REGISTRO_DO_DESFEITO)
      .eq("event_type", PIX_EM_PARTE)
      .eq("shop_id", shopId),
    supabaseAdmin
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shopId)
      .in("status", [...EM_ABERTO])
      .gt("starts_at", new Date().toISOString()),
  ]);
  const erro = [assinaturas, devolucoes, pix, emParte, horarios].find((r) => r.error)?.error;
  if (erro) throw new Error("COBRANCA_INDISPONIVEL", { cause: erro });

  const stripe = createStripeClient(ambiente);
  let incompleta = assinaturas.data!.length > ASSINATURAS;
  const porAssinatura = await Promise.all(
    assinaturas.data!.slice(0, ASSINATURAS).map(async ({ stripe_subscription_id: id }) => {
      const sub = await stripe.subscriptions.retrieve(id);
      const pagas: Stripe.Invoice[] = [];
      for await (const f of stripe.invoices.list({
        subscription: id,
        status: "paid",
        limit: 100,
      })) {
        if (f.amount_paid <= 0) continue;
        if (pagas.length === FATURAS) {
          incompleta = true;
          break;
        }
        pagas.push(f);
      }
      return Promise.all(pagas.map((f) => lerFatura(stripe, sub, f)));
    }),
  );
  const abertas = new Set(
    devolucoes
      .data!.filter((d) => d.situacao === "reservada" || d.situacao === "pendente")
      .map((d) => d.fatura),
  );
  const parcialDoPix = new Map(
    emParte.data!.map((e) => [
      e.event_id.split(":")[1],
      (e.raw_payload as { parcial?: { devolvido: number } }).parcial?.devolvido ?? 0,
    ]),
  );
  return {
    faturas: porAssinatura
      .flat()
      .sort((a, b) => b.pagaEm.localeCompare(a.pagaEm))
      .map(({ assinatura: _a, pagamento: _p, ...f }) =>
        !f.bloqueio && abertas.has(f.id)
          ? { ...f, escolhas: [], bloqueio: "Já há uma devolução em andamento." }
          : f,
      ),
    devolucoes: devolucoes.data!.map(paraATela),
    pixDaWoovi: pix.data!.map((p) => ({
      id: p.id,
      pagoEm: p.paid_at!,
      pagoCentavos: p.amount_cents,
      devolvidoCentavos: p.status === "refunded" ? p.amount_cents : (parcialDoPix.get(p.id) ?? 0),
    })),
    horariosFuturos: horarios.count ?? 0,
    incompleta,
  };
}

const RECUSA_DO_BANCO: Record<string, string> = {
  DEVOLUCAO_EM_ANDAMENTO:
    "Já há uma devolução em andamento para este pagamento. Espere ela terminar.",
  DEVOLUCAO_SALDO_MUDOU:
    "O valor já devolvido mudou enquanto a tela estava aberta. Confira de novo.",
  DEVOLUCAO_ACIMA_DO_SALDO: "O valor passa do que ainda pode ser devolvido.",
  DEVOLUCAO_DE_OUTRO_ESTABELECIMENTO: "Esta fatura não é deste estabelecimento.",
  DEVOLUCAO_PEDIDO_DIFERENTE: "Este pedido já foi feito com outros dados. Abra a fatura de novo.",
};

async function buscar(id: string): Promise<Devolucao> {
  const { data, error } = await supabaseAdmin
    .from("brizu_devolucoes_do_plano")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) throw new Error("devolucoes_indisponiveis");
  return data;
}

const resposta = (d: Devolucao): RespostaDaDevolucao => {
  if (d.situacao === "falhou") return { resultado: "recusada", mensagem: oQueFazer(d)! };
  if (d.situacao === "reservada") return { resultado: "em_conferencia", id: d.id };
  if (d.situacao === "pendente") return { resultado: "em_andamento", id: d.id };
  return { resultado: d.plano_em ? "devolvida" : "falta_o_plano", id: d.id };
};

export type PedidoDeDevolucao = {
  /** nasce quando a tela abre a confirmação: o segundo toque manda o mesmo */
  pedido: string;
  shopId: string;
  fatura: string;
  valorCentavos: number;
  /** quanto a tela mostrava como já devolvido */
  jaDevolvidoCentavos: number;
  motivo: string;
  escolha: EscolhaDoPlano;
  por: string;
};

export async function devolverMensalidade(p: PedidoDeDevolucao): Promise<RespostaDaDevolucao> {
  const ambiente = ambienteStripe();
  const stripe = createStripeClient(ambiente);
  try {
    const repetida = await supabaseAdmin
      .from("brizu_devolucoes_do_plano")
      .select("id")
      .eq("id", p.pedido)
      .maybeSingle();
    if (repetida.error) throw new Error("devolucoes_indisponiveis");
    if (repetida.data) return resposta(await buscar(p.pedido));

    const fatura = await stripe.invoices.retrieve(p.fatura);
    const assinatura = idDe(fatura.parent?.subscription_details?.subscription);
    if (!assinatura || fatura.status !== "paid") throw new Recusa("Esta fatura não está paga.");
    const { data: nossa, error } = await supabaseAdmin
      .from("stripe_subscriptions")
      .select("id")
      .eq("stripe_subscription_id", assinatura)
      .eq("shop_id", p.shopId)
      .eq("environment", ambiente)
      .maybeSingle();
    if (error) throw new Error("COBRANCA_INDISPONIVEL", { cause: error });
    if (!nossa) throw new Recusa(RECUSA_DO_BANCO.DEVOLUCAO_DE_OUTRO_ESTABELECIMENTO);

    const lida = await lerFatura(stripe, await stripe.subscriptions.retrieve(assinatura), fatura);
    if (lida.bloqueio) throw new Recusa(lida.bloqueio);
    if (lida.devolvidoCentavos !== p.jaDevolvidoCentavos) {
      throw new Recusa(RECUSA_DO_BANCO.DEVOLUCAO_SALDO_MUDOU);
    }
    if (p.valorCentavos > lida.pagoCentavos - lida.devolvidoCentavos) {
      throw new Recusa(RECUSA_DO_BANCO.DEVOLUCAO_ACIMA_DO_SALDO);
    }
    if (!lida.escolhas.includes(p.escolha)) {
      throw new Recusa("Esta fatura não aceita essa escolha para o plano. Abra a fatura de novo.");
    }

    return await comAuditoriaAntes(
      {
        action: "shop.plan_refund",
        actor_id: p.por,
        target_shop_id: p.shopId,
        reason: p.motivo,
        metadata: {
          devolucao: p.pedido,
          fatura: p.fatura,
          valor_cents: p.valorCentavos,
          escolha: p.escolha,
        },
      },
      () => reservarEDevolver(stripe, ambiente, p, lida),
    );
  } catch (e) {
    if (e instanceof Recusa) return { resultado: "recusada", mensagem: e.message };
    throw e;
  }
}

async function reservarEDevolver(
  stripe: Stripe,
  ambiente: StripeEnv,
  p: PedidoDeDevolucao,
  lida: Lida,
): Promise<RespostaDaDevolucao> {
  const { data: nova, error } = await supabaseAdmin.rpc("brizu_reservar_devolucao_do_plano", {
    _pedido: p.pedido,
    _shop_id: p.shopId,
    _ambiente: ambiente,
    _assinatura: lida.assinatura,
    _fatura: lida.id,
    _pagamento: lida.pagamento!,
    _meio: lida.meio ?? "",
    _periodo_inicio: lida.inicio,
    _periodo_fim: lida.fim,
    _pago_cents: lida.pagoCentavos,
    _ja_devolvido_cents: lida.devolvidoCentavos,
    _valor_cents: p.valorCentavos,
    _motivo: p.motivo,
    _escolha: p.escolha,
    _por: p.por,
  });
  if (error) {
    const regra = Object.keys(RECUSA_DO_BANCO).find((c) => error.message.includes(c));
    if (regra) throw new Recusa(RECUSA_DO_BANCO[regra]);
    throw new Error("devolucoes_indisponiveis", { cause: error });
  }
  const reserva = await buscar(p.pedido);
  // o outro toque reservou primeiro e está falando com a Stripe
  if (!nova) return resposta(reserva);

  let estorno: Stripe.Refund;
  try {
    // uma contestação pode ter chegado entre a conferência e a reserva
    const paga = await cobrancaDaFatura(stripe, lida.id);
    if (!paga || (await contestacaoImpede(stripe, paga.cobranca))) {
      const recusada = await mudar(reserva, { situacao: "falhou", erro: "contestacao" });
      throw new Recusa(oQueFazer(recusada)!);
    }
    estorno = await stripe.refunds.create(
      {
        payment_intent: reserva.pagamento,
        amount: reserva.valor_cents,
        metadata: { [MARCA_DA_DEVOLUCAO]: reserva.id },
      },
      { ...ESCRITA, idempotencyKey: `brizu_devolucao_${reserva.id}` },
    );
  } catch (e) {
    if (e instanceof Recusa) throw e;
    const { type, statusCode } = e as { type?: string; statusCode?: number };
    const recusou = type === "StripeInvalidRequestError" && statusCode === 400;
    if (recusou && !(await procurarNaStripe(stripe, reserva).catch(() => "duvida"))) {
      const recusada = await mudar(reserva, { situacao: "falhou", erro: codigoDoErro(e) });
      throw new Recusa(oQueFazer(recusada)!);
    }
    logger.error("[devolucao-do-plano] sem resposta da Stripe; a rotina confere", {
      devolucao: reserva.id,
      erro: codigoDoErro(e),
    });
    return { resultado: "em_conferencia", id: reserva.id };
  }
  return resposta(await aplicarEstorno(stripe, reserva, estorno));
}

/** O estorno desta reserva, se a Stripe o tem. */
async function procurarNaStripe(stripe: Stripe, d: Devolucao): Promise<Stripe.Refund | null> {
  if (d.id_na_stripe) return stripe.refunds.retrieve(d.id_na_stripe);
  for await (const e of stripe.refunds.list({ payment_intent: d.pagamento, limit: 100 })) {
    if (reservaDoEstorno(e, [d])) return e;
  }
  return null;
}

type Andamento = Partial<
  Pick<Devolucao, "situacao" | "id_na_stripe" | "erro" | "plano_em" | "plano_erro" | "aviso">
>;

/** Grava só se ninguém mudou a situação nesse meio-tempo; senão, devolve como está. */
async function mudar(d: Devolucao, novo: Andamento): Promise<Devolucao> {
  const { data, error } = await supabaseAdmin
    .from("brizu_devolucoes_do_plano")
    .update({ ...novo, updated_at: new Date().toISOString() })
    .eq("id", d.id)
    .eq("situacao", d.situacao)
    .select("*")
    .maybeSingle();
  if (error) throw new Error("devolucoes_indisponiveis");
  return data ?? (await buscar(d.id));
}

function situacaoDe(e: Stripe.Refund): "devolvida" | "pendente" | "falhou" {
  if (estornoNaoSaiu(e)) return "falhou";
  return e.status === "succeeded" ? "devolvida" : "pendente";
}

/** Leva a devolução ao que a Stripe diz agora e termina o que faltar: o plano e o aviso a quem pagou. */
async function aplicarEstorno(
  stripe: Stripe,
  antes: Devolucao,
  estorno: Stripe.Refund,
): Promise<Devolucao> {
  const situacao = situacaoDe(estorno);
  // o que falhou na Stripe não volta; o que confirmou só pode falhar, nunca voltar a processar
  const final = antes.situacao === "falhou" && !!antes.id_na_stripe;
  const atrasado = antes.situacao === "devolvida" && situacao === "pendente";
  let d = antes;
  if (antes.situacao !== situacao && !final && !atrasado) {
    d = await mudar(antes, {
      situacao,
      id_na_stripe: estorno.id,
      erro: situacao === "falhou" ? (estorno.failure_reason ?? null) : null,
    });
    if (d.situacao !== situacao) return d;
  }
  if (d.situacao === "falhou" && antes.situacao !== "reservada" && d.shop_id) {
    await registrarDevolucaoQueFalhou(d.shop_id, d.id, {
      valor: d.valor_cents,
      planoEncerrado: d.escolha === "encerrar" && !!d.plano_em,
    });
    if (d.aviso === "enviado") await avisarQueNaoChegou(d);
  }
  return d.situacao === "devolvida" ? terminar(stripe, d) : d;
}

/** Depois que a Stripe confirma: cumpre a escolha e avisa. O que falhar fica para a rotina. */
async function terminar(stripe: Stripe, d: Devolucao): Promise<Devolucao> {
  if (!d.plano_em) {
    try {
      await cumprirEscolha(stripe, d);
      d = await mudar(d, { plano_em: new Date().toISOString(), plano_erro: null });
    } catch (e) {
      const erro = codigoDoErro(e);
      logger.error("[devolucao-do-plano] ALERTA: devolvido e o plano ainda não mudou", {
        devolucao: d.id,
        assinatura: d.assinatura,
        erro,
      });
      return mudar(d, { plano_erro: erro });
    }
  }
  await avisarQuemPagou(d);
  return d;
}

async function cumprirEscolha(stripe: Stripe, d: Devolucao): Promise<void> {
  if (d.escolha === "manter") return;
  const sub = await stripe.subscriptions.retrieve(d.assinatura);
  if (viva(sub)) {
    if (d.escolha === "encerrar") {
      await stripe.subscriptions.cancel(sub.id, { prorate: false, invoice_now: false }, ESCRITA);
    } else if (!sub.cancel_at_period_end) {
      await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true }, ESCRITA);
    }
  }
  await sincronizarAssinatura(sub.id, d.ambiente as StripeEnv, `devolucao_${d.id}`, stripe);
}

const dia = (quando: string) =>
  new Date(quando).toLocaleDateString("pt-BR", { timeZone: DEFAULT_TZ });

export function textoDaDevolucao(
  d: Pick<Devolucao, "valor_cents" | "meio" | "periodo_inicio" | "periodo_fim" | "escolha">,
  loja: string | null,
  /** até quando o plano segue, se ele não renova */
  planoAte: string | null,
  doRamo: TextoDoRamo,
) {
  const prazo =
    d.meio === "pix" ? "O Pix costuma voltar em minutos." : "O prazo depende do banco do cartão.";
  const plano =
    d.escolha === "encerrar"
      ? `O plano foi encerrado agora, e não haverá novas cobranças. ${oQueContinua(doRamo)}`
      : d.escolha === "fim_do_periodo"
        ? `O plano continua${planoAte ? ` até ${dia(planoAte)}` : " até o fim do período já pago"} e não renova.`
        : "Nada muda no seu plano.";
  return {
    assunto: "Devolvemos um pagamento da sua assinatura do Brizu",
    mensagem: `Devolvemos ${formatBRLCents(d.valor_cents)} do pagamento da assinatura do Brizu${loja ? ` de ${loja}` : ""}, do período de ${dia(d.periodo_inicio)} a ${dia(d.periodo_fim)}. O valor volta pelo mesmo meio do pagamento. ${prazo} ${plano}`,
  };
}

/** Um aviso por devolução, mesmo com duas rodadas juntas: quem marca primeiro envia; se falhar, a marca sai. */
async function avisarQuemPagou(d: Devolucao): Promise<void> {
  if (d.aviso === "enviado") return;
  if (d.aviso && Date.now() - Date.parse(d.aviso) <= AVISO_PARADO_MS) return;
  const marca = new Date().toISOString();
  const gravar = (aviso: string | null, antes: string | null) => {
    const q = supabaseAdmin.from("brizu_devolucoes_do_plano").update({ aviso }).eq("id", d.id);
    return (antes ? q.eq("aviso", antes) : q.is("aviso", null)).select("id");
  };
  const reservado = await gravar(marca, d.aviso);
  if (reservado.error || !reservado.data?.length) return;
  let saiu = false;
  try {
    const { data: a, error } = await supabaseAdmin
      .from("stripe_subscriptions")
      .select("user_id, current_period_end, shops:shop_id(name, ramos)")
      .eq("stripe_subscription_id", d.assinatura)
      .maybeSingle();
    if (error) throw new Error("COBRANCA_INDISPONIVEL");
    saiu =
      !a ||
      (await avisarPessoa(
        { userId: a.user_id, shopId: d.shop_id },
        textoDaDevolucao(
          d,
          a.shops?.name ?? null,
          a.current_period_end,
          textoDoRamo(a.shops?.ramos),
        ),
        "devolucao_do_plano",
      ));
  } catch {
    saiu = false;
  }
  if (!saiu) logger.warn("[devolucao-do-plano] aviso não saiu", { devolucao: d.id });
  await gravar(saiu ? "enviado" : null, marca);
}

/** O banco recusou depois de confirmar, e quem pagou já tinha lido "Devolvemos": a correção sai uma vez. */
async function avisarQueNaoChegou(d: Devolucao): Promise<void> {
  const { data: marcada, error } = await supabaseAdmin
    .from("brizu_devolucoes_do_plano")
    .update({ aviso: "corrigido" })
    .eq("id", d.id)
    .eq("aviso", "enviado")
    .select("id");
  if (error) throw new Error("devolucoes_indisponiveis");
  if (!marcada.length) return;
  const { data: a } = await supabaseAdmin
    .from("stripe_subscriptions")
    .select("user_id")
    .eq("stripe_subscription_id", d.assinatura)
    .maybeSingle();
  const saiu =
    !!a &&
    (await avisarPessoa(
      { userId: a.user_id, shopId: d.shop_id },
      {
        assunto: "A devolução da sua assinatura do Brizu não chegou",
        mensagem: `A devolução de ${formatBRLCents(d.valor_cents)} que avisamos não foi aceita pelo banco, e o valor não voltou para você. Nossa equipe já foi avisada.`,
      },
      "devolucao_do_plano",
    ).catch(() => false));
  if (!saiu) logger.warn("[devolucao-do-plano] correção do aviso não saiu", { devolucao: d.id });
}

/**
 * Aviso da Stripe sobre um estorno. Só trata o que tem reserva no banco: a marca sozinha não vale. Devolve depois o
 * controle a quem chamou, que segue conferindo a assinatura para o que foi devolvido direto na Stripe.
 */
export async function tratarAvisoDeEstorno(
  objeto: Stripe.Charge | Stripe.Refund,
  stripe: Stripe,
): Promise<void> {
  const estornos: Stripe.Refund[] = [];
  if (objeto.object === "charge") {
    for await (const e of stripe.refunds.list({ charge: objeto.id, limit: 100 })) estornos.push(e);
  } else {
    estornos.push(await stripe.refunds.retrieve(objeto.id));
  }
  const pagamentos = [...new Set(estornos.map((e) => idDe(e.payment_intent)).filter((x) => !!x))];
  if (!pagamentos.length) return;
  const { data, error } = await supabaseAdmin
    .from("brizu_devolucoes_do_plano")
    .select("*")
    .in("pagamento", pagamentos as string[]);
  if (error) throw new Error("devolucoes_indisponiveis");
  for (const e of estornos) {
    const d = reservaDoEstorno(e, data);
    if (d) await aplicarEstorno(stripe, d, e);
  }
}

export type ConferenciaDasDevolucoes = { conferidas: number; pendentes: number; falhas: number };

/** Rotina de 10 minutos: descobre o que houve com as que ficaram sem resposta e termina as que pararam no meio. */
export async function conferirDevolucoes(): Promise<ConferenciaDasDevolucoes> {
  const r: ConferenciaDasDevolucoes = { conferidas: 0, pendentes: 0, falhas: 0 };
  const { data, error } = await supabaseAdmin
    .from("brizu_devolucoes_do_plano")
    .select("*")
    .or(
      `situacao.in.(reservada,pendente),and(situacao.eq.devolvida,plano_em.is.null),and(situacao.eq.devolvida,or(aviso.is.null,aviso.neq.enviado),created_at.gt.${new Date(Date.now() - AVISO_ATE_MS).toISOString()})`,
    )
    // a mais parada primeiro: nenhuma fica sempre para o fim
    .order("updated_at")
    .limit(POR_RODADA);
  if (error) throw new Error("devolucoes_indisponiveis");
  for (const d of data) {
    try {
      const stripe = createStripeClient(d.ambiente as StripeEnv);
      const estorno = await procurarNaStripe(stripe, d);
      let agora = d;
      if (estorno) agora = await aplicarEstorno(stripe, d, estorno);
      else if (Date.now() - Date.parse(d.created_at) > SEM_RESPOSTA_MS) {
        agora = await mudar(d, { situacao: "falhou", erro: "nao_criada" });
      }
      r.conferidas++;
      if (agora.situacao === "reservada" || (agora.situacao === "devolvida" && !agora.plano_em)) {
        r.pendentes++;
      }
      // na Stripe pode levar dias: aparece na tela e não derruba o monitoramento
      if (agora.situacao === "pendente") await mudar(agora, {});
    } catch (e) {
      r.falhas++;
      logger.error("[devolucao-do-plano] não conferida", {
        devolucao: d.id,
        erro: codigoDoErro(e),
      });
    }
  }
  return r;
}
