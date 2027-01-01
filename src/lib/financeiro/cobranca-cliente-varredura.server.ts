/**
 * Varredura da cobrança do cliente final (plano B11, fatia 3). Roda a cada minuto
 * pelo pg_cron (/api/public/hooks/cobranca-cliente-varredura) e cobre, num lugar
 * só, tudo o que muda DEPOIS de a sessão da Stripe existir:
 *
 * 1. pago → confirma o agendamento que aguardava pagamento; pago que chegou
 *    depois de a própria varredura liberar o horário → estorna o saldo
 *    automaticamente (rotina da B11.5). Cancelamento pela loja ou pelo cliente
 *    não estorna sozinho: reter ou devolver o sinal é decisão da loja;
 * 2. rodada aberta que já não vale (agendamento encerrado, reserva vencida,
 *    subconta trocada ou inativa, meio desligado, preço, política ou taxa mudados)
 *    → expira na Stripe e cancela; rodada antiga (sessão já morta) → encerra;
 * 3. reserva vencida sem pagamento → libera o horário (o banco ainda confere);
 * 1d. pago depois da falta → valor retido, no livro;
 * 4. contestação ou estorno do painel cujo aviso se perdeu → acha e relê na Stripe (contestacao.server.ts);
 * 5. contestação perdida, ou que virou ganha → acerta o repasse do estabelecimento (repasse.server.ts).
 *
 * A lista de trabalho vem do banco POR ESTADO (brizu_cobranca_pendencias), não
 * por janela de tempo: nada que precise de ação fica de fora para sempre. Uma
 * trava com prazo garante uma varredura por vez. Cada passo é idempotente e
 * falha fechado: na dúvida não libera nada e tenta no próximo minuto.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { clienteStripeDaPlataforma } from "@/lib/financeiro/payments.server";
import type { StripeDoRepasse } from "@/lib/financeiro/repasse.server";
import {
  COLUNAS_DA_RODADA,
  encerrarRodadaAberta,
  politicaDaLoja,
  taxaDaPlataforma,
  valorACobrar,
  type RodadaDeCobranca,
} from "@/lib/financeiro/cobranca-cliente.server";

type ClienteStripe = Pick<Stripe, "checkout" | "refunds" | "disputes"> & StripeDoRepasse;

/**
 * O mesmo cliente da plataforma que cria as sessões (B11.4) e o Connect: uma
 * fonte só para a conta e a chave da Stripe.
 */
export function clienteStripeDaCobranca(): Stripe {
  return clienteStripeDaPlataforma();
}

const LIMITE = 200;
/** Ids por consulta: lista longa estoura o tamanho da URL do PostgREST. */
const LOTE = 50;

function emLotes<T>(itens: T[]): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += LOTE) lotes.push(itens.slice(i, i + LOTE));
  return lotes;
}

/** select ... in(coluna, ids) em lotes; erro em qualquer lote = erro. */
async function lerEmLotes<T>(
  ids: string[],
  consulta: (lote: string[]) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<{ data: T[]; error: unknown }> {
  const todos: T[] = [];
  for (const lote of emLotes(ids)) {
    const { data, error } = await consulta(lote);
    if (error) return { data: [], error };
    todos.push(...((data ?? []) as T[]));
  }
  return { data: todos, error: null };
}
const TRAVA = "varredura-cobranca-cliente";
/** A trava vence sozinha se a varredura morrer no meio. */
const PRAZO_DA_TRAVA_S = 10 * 60;
/** Renova a posse se passou isto desde a última renovação (bem abaixo do prazo). */
const RENOVAR_A_CADA_MS = 60 * 1000;

type ResumoVarredura = {
  ocupada: boolean;
  confirmados: number;
  estornados: number;
  estornosConciliados: number;
  retidos: number;
  estornosDoPainel: number;
  contestacoesConferidas: number;
  repassesAcertados: number;
  rodadasEncerradas: number;
  pagamentosConciliados: number;
  reservasLiberadas: number;
  pendencias: number;
};

type Pendencia = {
  tipo: "confirmar" | "estornar" | "conferir" | "encerrar" | "conciliar" | "liberar" | "reter";
  pagamento_id: string | null;
  agendamento_id: string | null;
};

type Agendamento = {
  id: string;
  shop_id: string;
  status: string;
  price: number | string | null;
  payment_hold_until: string | null;
};

type Conta = {
  shop_id: string;
  stripe_connected_account_id: string | null;
  stripe_status: string | null;
  card_enabled: boolean | null;
  pix_enabled: boolean | null;
  policy_type: string;
  deposit_type: string | null;
  deposit_value: number | string | null;
};

type RodadaLida = RodadaDeCobranca & { shop_id: string; appointment_id: string | null };

/** A rodada ainda cobra exatamente o que a loja e o agendamento dizem agora? */
function rodadaAindaVale(
  l: RodadaLida,
  ag: Agendamento | undefined,
  conta: Conta | undefined,
  agora: number,
) {
  if (!ag || (ag.status !== "pending" && ag.status !== "confirmed")) return false;
  // reserva vencida: a sessão não pode seguir pagável com o horário a liberar
  if (
    ag.status === "pending" &&
    ag.payment_hold_until &&
    Date.parse(ag.payment_hold_until) <= agora
  ) {
    return false;
  }
  if (!conta || conta.stripe_status !== "ACTIVE") return false;
  if (!conta.stripe_connected_account_id) return false;
  if (conta.stripe_connected_account_id !== l.stripe_destination_account) return false;
  const params = l.stripe_checkout_params as { payment_method_types?: string[] } | null;
  const meios: string[] = [];
  if (conta.card_enabled) meios.push("card");
  if (conta.pix_enabled) meios.push("pix");
  // meio desligado depois da sessão: a sessão não pode oferecer o que a loja tirou
  if ((params?.payment_method_types ?? []).some((m) => !meios.includes(m))) return false;
  const preco = Math.round(Number(ag.price ?? 0) * 100);
  const valor = valorACobrar(preco, politicaDaLoja(conta));
  return valor === l.amount_cents && taxaDaPlataforma(valor) === (l.platform_fee_cents ?? 0);
}

/**
 * Pagamento iniciado (Pix gerado, 3DS, processando) cujo webhook não chegou:
 * lê a sessão na Stripe e entrega o estado ao MESMO tratamento do webhook da B11.2,
 * que confere PaymentIntent, valor e destino antes de gravar. "em_voo" = ainda
 * sem desfecho na Stripe.
 */
async function conciliarPagamento(
  stripe: ClienteStripe,
  sessaoId: string,
  linha: { id: string; status: string },
): Promise<"resolvido" | "em_voo" | "erro"> {
  let s: Stripe.Checkout.Session;
  try {
    s = await stripe.checkout.sessions.retrieve(sessaoId, { expand: ["payment_intent"] });
  } catch {
    return "erro";
  }
  const pi = s.payment_intent && typeof s.payment_intent === "object" ? s.payment_intent : null;
  let tipo: string;
  // sessão expirada sobre linha PROCESSING: o Pix gerado não foi pago a tempo
  if (s.status === "expired") {
    tipo =
      linha.status === "PROCESSING"
        ? "checkout.session.async_payment_failed"
        : "checkout.session.expired";
  } else if (s.status === "complete" && s.payment_status === "paid")
    tipo = "checkout.session.completed";
  else if (s.status === "complete" && pi?.status === "succeeded") {
    tipo = "checkout.session.async_payment_succeeded";
  } else if (
    s.status === "complete" &&
    pi &&
    ["canceled", "requires_payment_method"].includes(pi.status)
  ) {
    tipo = "checkout.session.async_payment_failed";
  } else return "em_voo";
  try {
    const { tratarEventoCobrancaCliente } =
      await import("@/lib/financeiro/cobranca-cliente-webhook.server");
    const evento = {
      id: `conciliacao:${s.id}:${tipo}`,
      type: tipo,
      data: { object: s },
    } as unknown as Stripe.Event;
    await tratarEventoCobrancaCliente(evento, () => stripe);
    // só conta como resolvido se a linha mudou de fato; sem efeito = segue na fila
    const { data: depois, error } = await supabaseAdmin
      .from("customer_payments")
      .select("status")
      .eq("id", linha.id)
      .maybeSingle();
    if (error || !depois) return "erro";
    return depois.status !== linha.status ? "resolvido" : "em_voo";
  } catch (e) {
    logger.error("[cobranca-varredura] conciliação de pagamento pendente", {
      sessao: sessaoId,
      erro: (e as Error).message,
    });
    return "erro";
  }
}

/** Rodada que não pôde ser resolvida vai para o fim do rodízio. */
async function adiar(pagamentoId: string, agora: number) {
  await supabaseAdmin
    .from("customer_payments")
    .update({ updated_at: new Date(agora).toISOString() })
    .eq("id", pagamentoId)
    .eq("status", "PENDING");
}

async function executar(
  stripe: ClienteStripe,
  agora: number,
  resumo: ResumoVarredura,
  manter: (forcar?: boolean) => Promise<boolean> = async () => true,
): Promise<void> {
  const { data: lista, error } = await supabaseAdmin.rpc("brizu_cobranca_pendencias", {
    p_limite: LIMITE,
  });
  if (error) {
    resumo.pendencias++;
    return;
  }
  const pend = (lista ?? []) as Pendencia[];

  // 1a. pagos que aguardavam: confirma
  for (const p of pend.filter((x) => x.tipo === "confirmar" && x.agendamento_id)) {
    if (!(await manter())) return void resumo.pendencias++;
    const { data, error: e } = await supabaseAdmin.rpc("brizu_confirmar_agendamento_pago", {
      p_appointment_id: p.agendamento_id!,
    });
    if (e) resumo.pendencias++;
    else if (data === "confirmado") resumo.confirmados++;
  }

  if (!(await manter())) return void resumo.pendencias++;

  // 1b. pago em agendamento cancelado: estorna o saldo (motivo estável por fato:
  // repetir devolve a MESMA reserva de estorno, nunca uma segunda)
  for (const p of pend.filter((x) => x.tipo === "estornar" && x.pagamento_id)) {
    // posse conferida também dentro do laço: uma passada lenta nunca age em
    // paralelo com a seguinte
    if (!(await manter())) return void resumo.pendencias++;
    try {
      const { estornarPagamentoCliente } = await import("@/lib/financeiro/payments.server");
      await estornarPagamentoCliente(
        p.pagamento_id!,
        undefined,
        `agendamento_cancelado:${p.agendamento_id}:${p.pagamento_id}`,
      );
      resumo.estornados++;
    } catch (e) {
      resumo.pendencias++;
      logger.error("[cobranca-varredura] estorno automático pendente", {
        pagamento: p.pagamento_id,
        erro: (e as Error).message,
      });
    }
  }

  if (!(await manter())) return void resumo.pendencias++;

  // 1c. estornos abertos (RESERVED/PENDING) cujo webhook refund.* falhou ou se
  // perdeu: a B11.5 pergunta à Stripe e aplica o resultado
  try {
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    // lote pequeno: cada pagamento faz chamadas à Stripe e a posse é renovada entre lotes
    const c = await conciliarEstornosAbertos(10);
    resumo.estornosConciliados += c.conciliados;
    resumo.pendencias += c.falhas;
  } catch (e) {
    resumo.pendencias++;
    logger.error("[cobranca-varredura] conciliação de estornos falhou", {
      erro: (e as Error).message,
    });
  }

  if (!(await manter())) return void resumo.pendencias++;

  // 1d. pago depois da falta: o banco relê a situação, e a falta desfeita no meio não conta
  for (const p of pend.filter((x) => x.tipo === "reter" && x.agendamento_id)) {
    if (!(await manter())) return void resumo.pendencias++;
    const { data, error: e } = await supabaseAdmin.rpc("brizu_reter_pagamento_tardio", {
      _appointment_id: p.agendamento_id!,
    });
    if (e) resumo.pendencias++;
    else if (data) resumo.retidos++;
  }

  // 2. rodadas abertas: conferir (recentes) ou encerrar (antigas)
  const abertas = pend.filter(
    (x) => (x.tipo === "conferir" || x.tipo === "encerrar") && x.pagamento_id,
  );
  const bloqueados = new Set<string>();
  if (abertas.length) {
    const { data: rodadas, error: eRows } = await lerEmLotes<RodadaLida>(
      abertas.map((x) => x.pagamento_id!),
      (lote) =>
        supabaseAdmin
          .from("customer_payments")
          .select(`${COLUNAS_DA_RODADA}, shop_id, appointment_id`)
          .in("id", lote)
          .eq("status", "PENDING"),
    );
    const agIds = [
      ...new Set(rodadas.map((r) => r.appointment_id).filter((x): x is string => !!x)),
    ];
    const lojas = [...new Set(rodadas.map((r) => r.shop_id))];
    const { data: ags, error: eAgs } = await lerEmLotes<Agendamento>(agIds, (lote) =>
      supabaseAdmin
        .from("appointments")
        .select("id, shop_id, status, price, payment_hold_until")
        .in("id", lote),
    );
    const { data: contas, error: eContas } = await lerEmLotes<Conta>(lojas, (lote) =>
      supabaseAdmin
        .from("tenant_payment_accounts")
        .select(
          "shop_id, stripe_connected_account_id, stripe_status, card_enabled, pix_enabled, policy_type, deposit_type, deposit_value",
        )
        .in("shop_id", lote),
    );
    if (eRows || eAgs || eContas) {
      // sem os dados não dá para decidir: nada é liberado nesta passada
      resumo.pendencias++;
      for (const x of abertas) if (x.agendamento_id) bloqueados.add(x.agendamento_id);
    } else {
      const agDe = new Map(ags.map((a) => [a.id, a]));
      const contaDe = new Map(contas.map((c) => [c.shop_id, c]));
      const antigas = new Set(
        abertas.filter((x) => x.tipo === "encerrar").map((x) => x.pagamento_id),
      );
      for (const l of rodadas) {
        if (!(await manter())) return void resumo.pendencias++;
        const ag = l.appointment_id ? agDe.get(l.appointment_id) : undefined;
        if (!antigas.has(l.id) && rodadaAindaVale(l, ag, contaDe.get(l.shop_id), agora)) continue;
        const fim = await encerrarRodadaAberta(stripe, l.shop_id, l, agora);
        if (fim === "encerrada") resumo.rodadasEncerradas++;
        else if (fim === "em_voo" && l.provider_checkout_session_id) {
          // pagamento iniciado: pergunta à Stripe e aplica como o webhook faria
          const r = await conciliarPagamento(stripe, l.provider_checkout_session_id, l);
          if (r === "resolvido") resumo.pagamentosConciliados++;
          else resumo.pendencias++;
          if (l.appointment_id) bloqueados.add(l.appointment_id);
          if (r !== "resolvido") await adiar(l.id, agora);
        } else {
          resumo.pendencias++;
          if (l.appointment_id) bloqueados.add(l.appointment_id);
          await adiar(l.id, agora);
        }
      }
    }
  }

  if (!(await manter(true))) return void resumo.pendencias++;

  // 2b. PROCESSING (Pix gerado) sem notícia do webhook: confere na Stripe
  for (const p of pend.filter((x) => x.tipo === "conciliar" && x.pagamento_id)) {
    if (!(await manter())) return void resumo.pendencias++;
    const { data: linha, error: eLinha } = await supabaseAdmin
      .from("customer_payments")
      .select("id, status, provider_checkout_session_id, appointment_id")
      .eq("id", p.pagamento_id!)
      .maybeSingle();
    if (eLinha) {
      // sem ler o pagamento não se decide nada: fica pendente e o horário não é liberado
      resumo.pendencias++;
      if (p.agendamento_id) bloqueados.add(p.agendamento_id);
      continue;
    }
    if (!linha || linha.status !== "PROCESSING" || !linha.provider_checkout_session_id) continue;
    const r = await conciliarPagamento(stripe, linha.provider_checkout_session_id, linha);
    if (r === "resolvido") resumo.pagamentosConciliados++;
    else {
      resumo.pendencias++;
      await supabaseAdmin
        .from("customer_payments")
        .update({ updated_at: new Date(agora).toISOString() })
        .eq("id", linha.id)
        .eq("status", "PROCESSING");
    }
    if (linha.appointment_id) bloqueados.add(linha.appointment_id);
  }

  if (!(await manter(true))) return void resumo.pendencias++;

  // 3. reservas vencidas: o banco libera só sem rodada aberta e sem pagamento
  for (const p of pend.filter((x) => x.tipo === "liberar" && x.agendamento_id)) {
    if (!(await manter())) return void resumo.pendencias++;
    if (bloqueados.has(p.agendamento_id!)) continue;
    const { data, error: e } = await supabaseAdmin.rpc("brizu_liberar_reserva_vencida", {
      p_appointment_id: p.agendamento_id!,
    });
    if (e) resumo.pendencias++;
    else if (data === "liberado") resumo.reservasLiberadas++;
    else if (data === "rodada_aberta" || data === "pagamento_existente") resumo.pendencias++;
  }

  if (!(await manter(true))) return void resumo.pendencias++;

  // 4. estornos do painel e contestações: por último, para a leitura deles nunca atrasar uma reserva
  const { conferirEstornosDoPainel } = await import("@/lib/financeiro/estorno-do-painel.server");
  const e = await conferirEstornosDoPainel(stripe, agora, manter);
  resumo.estornosDoPainel += e.registrados;
  resumo.pendencias += e.falhas;
  const { conferirContestacoes } = await import("@/lib/financeiro/contestacao.server");
  const c = await conferirContestacoes(stripe, agora, manter);
  resumo.contestacoesConferidas += c.conferidas;
  resumo.pendencias += c.falhas;
  // depois da leitura: a perdida e a ganha que acabaram de chegar já entram nesta passada
  const { acertarRepasses } = await import("@/lib/financeiro/repasse.server");
  const m = await acertarRepasses(stripe, manter);
  resumo.repassesAcertados += m.feitos;
  resumo.pendencias += m.falhas;
}

export async function varrerCobrancasDoCliente(deps: {
  stripe: ClienteStripe;
  agora?: () => number;
}): Promise<ResumoVarredura> {
  const agora = (deps.agora ?? Date.now)();
  const resumo: ResumoVarredura = {
    ocupada: false,
    confirmados: 0,
    estornados: 0,
    estornosConciliados: 0,
    retidos: 0,
    estornosDoPainel: 0,
    contestacoesConferidas: 0,
    repassesAcertados: 0,
    rodadasEncerradas: 0,
    pagamentosConciliados: 0,
    reservasLiberadas: 0,
    pendencias: 0,
  };
  const { data: dono, error } = await supabaseAdmin.rpc("brizu_tentar_trava", {
    p_nome: TRAVA,
    p_segundos: PRAZO_DA_TRAVA_S,
  });
  if (error) {
    resumo.pendencias++;
    return resumo;
  }
  if (!dono) {
    // outra varredura em curso: não processa as mesmas linhas em paralelo
    resumo.ocupada = true;
    return resumo;
  }
  // passada longa (muitas chamadas à Stripe): a posse é conferida antes de cada
  // item e renovada por TEMPO (a cada minuto, e a cada 10 itens), nunca perto do
  // prazo; se a perdeu, para — outra varredura assumiu
  let ultimaRenovacao = Date.now();
  let chamadas = 0;
  const manter = async (forcar = false) => {
    chamadas++;
    if (!forcar && chamadas % 10 !== 0 && Date.now() - ultimaRenovacao < RENOVAR_A_CADA_MS) {
      return true;
    }
    ultimaRenovacao = Date.now();
    const { data: ok, error: e } = await supabaseAdmin.rpc("brizu_renovar_trava", {
      p_nome: TRAVA,
      p_dono: dono,
      p_segundos: PRAZO_DA_TRAVA_S,
    });
    return !e && ok === true;
  };
  try {
    await executar(deps.stripe, agora, resumo, manter);
  } finally {
    await supabaseAdmin.rpc("brizu_soltar_trava", { p_nome: TRAVA, p_dono: dono });
  }
  return resumo;
}
