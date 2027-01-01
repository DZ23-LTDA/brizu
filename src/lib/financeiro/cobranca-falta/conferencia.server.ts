/**
 * Conferência na Stripe das faltas em cobrança ('pending') — a ferramenta de
 * reconciliação pedida na correção 2c.
 *
 * Uma falta fica 'pending' quando a cobrança começou e o resultado não foi
 * gravado: resposta perdida (rede, 5xx), PaymentIntent ainda em andamento
 * (processing, requires_action) ou falha ao gravar depois de cobrar. Ninguém
 * cobra de novo uma falta 'pending' (gatilho do banco e reserva atômica); esta
 * conferência é o que a tira desse estado, olhando só o que a Stripe diz:
 *
 * - um PaymentIntent desta falta confirmado ('succeeded')  → 'paid', com o
 *   lançamento no razão;
 * - mais de um confirmado, ou valor/moeda que não batem      → fica 'pending',
 *   com a marca para conferência manual (nada automático mexe em dinheiro);
 * - algum ainda em andamento                                 → fica 'pending';
 * - nenhum, ou só recusados de vez, depois da CARÊNCIA       → 'failed' (libera
 *   nova tentativa: nada foi cobrado).
 *
 * NUNCA cria cobrança: só lê PaymentIntents (retrieve e list) e grava o estado.
 *
 * Os PaymentIntents são achados pela metadata `dz23_event_id`, que a cobrança
 * grava em todo PaymentIntent de falta, entre os do customer do cliente (a
 * listagem da Stripe é consistente; a busca por metadata não é). O id gravado
 * no evento, se houver, também entra.
 *
 * A carência conta de `updated_at`, que o gatilho do banco põe em now() a cada
 * UPDATE: ninguém consegue fazer a falta parecer mais antiga do que é (mexer
 * nela só ADIA a conferência). Sem carência, um pedido de cobrança ainda em
 * voo poderia ser dado como "nada cobrado" e a falta, cobrada duas vezes.
 *
 * Toda gravação é compara-e-troca: só se a falta segue 'pending' e com o MESMO
 * updated_at que foi lido. Duas conferências ao mesmo tempo (cron e botão)
 * não lançam a receita duas vezes.
 */
import type Stripe from "stripe";
import type { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { lerFusoDaLoja } from "@/lib/loja/fuso-da-loja.server";
import { diaNaLoja } from "@/lib/shop-clock";
import { semDadoPessoal } from "@/lib/infra/erro-para-o-navegador";
import { logger } from "@/lib/infra/logger";

type Admin = typeof supabaseAdmin;
type StripeDaConferencia = Pick<Stripe, "paymentIntents" | "customers">;
type CamposDaFalta = Database["public"]["Tables"]["barber_no_show_events"]["Update"];

/** 15 minutos: bem acima do tempo máximo de um pedido à Stripe com repetições. */
const CARENCIA_PADRAO_MS = 15 * 60 * 1000;

/**
 * A falta está parada há pelo menos `ms`, pelo relógio do BANCO (achado do
 * Codex). Erro ao conferir = "não está parada" (fecha: não libera nada).
 */
export async function faltaParadaHa(admin: Admin, eventoId: string, ms: number): Promise<boolean> {
  const { data, error } = await (
    admin as unknown as {
      rpc: (
        fn: "brizu_falta_parada_ha",
        args: { _event_id: string; _segundos: number },
      ) => PromiseLike<{ data: boolean | null; error: unknown }>;
    }
  ).rpc("brizu_falta_parada_ha", { _event_id: eventoId, _segundos: Math.ceil(ms / 1000) });
  if (error) {
    logger.error("[cobranca-falta] não deu para conferir há quanto tempo a falta está parada", {
      eventId: eventoId,
    });
    return false;
  }
  return data === true;
}

/** Status em que o PaymentIntent já não vira cobrança. */
const RECUSADO_DE_VEZ = new Set(["requires_payment_method", "canceled"]);

type ResultadoDaConferencia =
  | { eventoId: string; desfecho: "pago"; paymentIntentId: string; financeiroPendente: boolean }
  | { eventoId: string; desfecho: "falhou"; motivo: string }
  | { eventoId: string; desfecho: "em_andamento"; motivo: string; paymentIntentId?: string }
  | { eventoId: string; desfecho: "conferencia_manual"; motivo: string }
  | { eventoId: string; desfecho: "nao_pendente"; status: string | null }
  | { eventoId: string; desfecho: "mudou"; motivo: string }
  | { eventoId: string; desfecho: "erro"; motivo: string };

type Evento = {
  id: string;
  shop_id: string;
  client_id: string | null;
  charge_amount: number;
  charge_status: string;
  stripe_payment_intent_id: string | null;
  stripe_error?: string | null;
  created_at: string;
  updated_at: string;
};

type PI = Stripe.PaymentIntent;

/**
 * Marca gravada no evento JUNTO com 'paid' e tirada só depois de a receita
 * entrar no razão. Se o processo cair no meio, a marca fica: o cron
 * (lancarReceitasPendentes) retoma o lançamento, que é idempotente.
 */
/** Lançamento com a referência da falta, mas com conteúdo que não confere. */
class ReceitaDivergente extends Error {}

export function marcaReceitaALancar(piId: string): string {
  return `receita a lançar no razão (${piId})`;
}

/**
 * Lança a receita da falta no razão, uma vez por PaymentIntent: a descrição
 * leva o id do PaymentIntent e, se já houver lançamento com ele na loja, não
 * lança de novo (o razão não tem coluna de referência; ver pendência do
 * outbox). Compartilhado com a cobrança (chargeNoShowEvent). Devolve se a
 * receita está no razão.
 */
async function lancarReceitaDaFalta(
  admin: Admin,
  p: {
    shopId: string;
    amountCents: number;
    descricao: string;
    eventoId: string;
    piId: string;
    /** quando a Stripe confirmou a cobrança; o lançamento entra nesse dia */
    cobradoEm?: Date;
  },
): Promise<boolean> {
  const externalRef = `falta:${p.piId}`;
  // existe lançamento com a referência? e ele é o desta falta (valor e tipo)?
  const jaLancada = async (): Promise<boolean | null> => {
    const { data, error } = await admin
      .from("finance_entries")
      .select("id, amount_cents, kind")
      .eq("shop_id", p.shopId)
      .eq("external_ref", externalRef)
      .limit(1);
    if (error) return null;
    const l = data?.[0];
    if (!l) return false;
    if (l.amount_cents !== p.amountCents || l.kind !== "income") {
      throw new ReceitaDivergente(
        `lançamento ${externalRef} com ${l.kind} ${l.amount_cents}, a falta vale income ${p.amountCents}`,
      );
    }
    return true;
  };
  const antes = await jaLancada();
  if (antes === null) {
    logger.error("[cobranca-falta] não deu para conferir o razão antes de lançar", {
      eventId: p.eventoId,
    });
    return false;
  }
  if (antes) return true;

  // o lançamento entra no dia da loja: sem o relógio dela, não lança agora (a próxima conferência tenta)
  let fuso: string;
  try {
    fuso = await lerFusoDaLoja(admin, p.shopId);
  } catch {
    logger.error("[cobranca-falta] não deu para ler o relógio da loja", { eventId: p.eventoId });
    return false;
  }

  // categoria determinística: a mais antiga "Multa..." da loja (mais de uma não
  // pode virar "nenhuma" e criar outra a cada lançamento)
  const { data: cats, error: catErr } = await admin
    .from("finance_categories")
    .select("id")
    .eq("shop_id", p.shopId)
    .eq("kind", "income")
    .ilike("name", "Multa%")
    .order("created_at", { ascending: true })
    .limit(1);
  if (catErr) {
    logger.error("[cobranca-falta] não deu para ler a categoria da receita", {
      eventId: p.eventoId,
    });
    return false;
  }
  let catId = cats?.[0]?.id as string | undefined;
  if (!catId) {
    const { data: created } = await admin
      .from("finance_categories")
      .insert({ shop_id: p.shopId, name: "Multa por falta", kind: "income", color: "#ef4444" })
      .select("id")
      .single();
    catId = created?.id;
  }
  if (!catId) {
    logger.error("[cobranca-falta] sem categoria para lançar a receita", { eventId: p.eventoId });
    return false;
  }
  // o índice único (shop_id, external_ref) segura a repetição: quem chega
  // depois não insere de novo, mesmo que o primeiro INSERT tenha "falhado"
  // só na resposta
  const { error } = await admin.from("finance_entries").upsert(
    {
      shop_id: p.shopId,
      category_id: catId,
      kind: "income",
      amount_cents: p.amountCents,
      description: `${p.descricao} (${p.piId})`,
      entry_date: diaNaLoja(p.cobradoEm ?? new Date(), fuso),
      external_ref: externalRef,
    },
    { onConflict: "shop_id,external_ref", ignoreDuplicates: true },
  );
  if (error) {
    logger.error("[cobranca-falta] gravação da receita da falta respondeu erro", error, {
      eventId: p.eventoId,
      paymentIntentId: p.piId,
    });
  }
  // resposta ambígua: a verdade é o que está no razão agora
  const depois = await jaLancada();
  if (!depois) {
    logger.error("[cobranca-falta] receita da falta NÃO está no razão", {
      eventId: p.eventoId,
      paymentIntentId: p.piId,
      amountCents: p.amountCents,
    });
    return false;
  }
  return true;
}

/**
 * Lança a receita e, se entrou, tira a marca do evento (só se a marca ainda é
 * a deste PaymentIntent). Se não entrou, a marca fica para o cron retomar.
 */
/**
 * Separa a marca "receita a lançar" de uma revisão anexada a ela (cobrança
 * dupla achada enquanto a receita esperava: "<marca> | revisão manual: ...").
 * Devolve o que fica no evento depois de a receita entrar no razão.
 */
function restoDepoisDaReceita(stripeError: string | null, piId: string): string | null {
  const marca = marcaReceitaALancar(piId);
  if (stripeError === marca) return null;
  if (stripeError?.startsWith(`${marca} | `)) return stripeError.slice(marca.length + 3);
  return stripeError;
}

export async function concluirReceitaDaFalta(
  admin: Admin,
  p: Parameters<typeof lancarReceitaDaFalta>[1] & {
    /** a marca como está no evento (pode ter revisão anexada); padrão: só a marca */
    marcaAtual?: string;
  },
): Promise<boolean> {
  const marcaAtual = p.marcaAtual ?? marcaReceitaALancar(p.piId);
  let lancou: boolean;
  try {
    lancou = await lancarReceitaDaFalta(admin, p);
  } catch (e) {
    if (!(e instanceof ReceitaDivergente)) throw e;
    // a referência existe com outro valor: não dá a receita por lançada; sai
    // da fila de retomada com a marca de revisão manual
    logger.error("[cobranca-falta] lançamento da falta com conteúdo divergente", {
      eventId: p.eventoId,
      paymentIntentId: p.piId,
    });
    const resto = restoDepoisDaReceita(marcaAtual, p.piId);
    await admin
      .from("barber_no_show_events")
      .update({
        stripe_error: `revisão manual da receita: ${e.message}${resto ? ` | ${resto}` : ""}`,
      })
      .eq("id", p.eventoId)
      .eq("stripe_error", marcaAtual);
    return false;
  }
  if (lancou) {
    // tira só a parte da receita; uma revisão anexada (cobrança dupla) fica
    await admin
      .from("barber_no_show_events")
      .update({ stripe_error: restoDepoisDaReceita(marcaAtual, p.piId) })
      .eq("id", p.eventoId)
      .eq("stripe_error", marcaAtual);
  }
  return lancou;
}

/** PaymentIntents desta falta entre os do customer (paginado, desde a criação do evento). */
/** Tempo máximo de cada chamada à Stripe na conferência (o cron tem 55 s). */
const TIMEOUT_STRIPE_MS = 15_000;

function conferirPrazo(prazo?: number) {
  if (prazo && Date.now() > prazo) {
    throw new Error("orçamento de tempo da rodada esgotado; segue na próxima");
  }
}

async function paymentIntentsDaFalta(
  stripe: StripeDaConferencia,
  customerId: string,
  evento: Evento,
  prazo?: number,
): Promise<PI[]> {
  // um dia de folga para relógios diferentes; a falta nunca é cobrada antes de existir
  const desde = Math.floor(new Date(evento.created_at).getTime() / 1000) - 86400;
  const achados: PI[] = [];
  let depoisDe: string | undefined;
  for (let pagina = 0; pagina < 10; pagina++) {
    conferirPrazo(prazo);
    const lista = await stripe.paymentIntents.list(
      {
        customer: customerId,
        created: { gte: desde },
        limit: 100,
        ...(depoisDe ? { starting_after: depoisDe } : {}),
      },
      { timeout: TIMEOUT_STRIPE_MS },
    );
    for (const pi of lista.data) {
      if (pi.metadata?.dz23_event_id === evento.id) achados.push(pi);
    }
    if (!lista.has_more || lista.data.length === 0) return achados;
    depoisDe = lista.data[lista.data.length - 1].id;
  }
  // lista grande demais para conferir com segurança: quem chama não decide nada
  throw new Error("lista de PaymentIntents do cliente longa demais para conferir");
}

/**
 * PaymentIntents com a metadata desta falta em toda a conta (achado do Codex):
 * não depende do customer ATUAL do cliente, que pode ter sumido (cliente
 * apagado = client_id nulo) ou mudado. O índice de busca da Stripe atrasa
 * segundos; a carência de 15 minutos cobre isso.
 */
async function paymentIntentsPelaMetadata(
  stripe: StripeDaConferencia,
  eventoId: string,
  prazo?: number,
): Promise<PI[]> {
  const achados: PI[] = [];
  let pagina: string | undefined;
  for (let i = 0; i < 5; i++) {
    conferirPrazo(prazo);
    const r = await stripe.paymentIntents.search(
      {
        query: `metadata['dz23_event_id']:'${eventoId}'`,
        limit: 100,
        ...(pagina ? { page: pagina } : {}),
      },
      { timeout: TIMEOUT_STRIPE_MS },
    );
    for (const pi of r.data) {
      if (pi.metadata?.dz23_event_id === eventoId) achados.push(pi);
    }
    if (!r.has_more || !r.next_page) return achados;
    pagina = r.next_page;
  }
  throw new Error("busca de PaymentIntents da falta longa demais para conferir");
}

/**
 * Quando a cobrança aconteceu de fato: o `created` do Charge do PaymentIntent
 * (achado do Codex), não o do PaymentIntent, que pode ter ficado em
 * processing por dias. Usado em `charged_at` e no dia da receita, nos dois
 * caminhos (cobrança e conferência). Sem o Charge, cai no `created` do PI.
 */
export async function momentoDaCobranca(stripe: StripeDaConferencia, pi: PI): Promise<Date> {
  const doCharge = (c: PI["latest_charge"]) =>
    c && typeof c === "object" && typeof c.created === "number" ? new Date(c.created * 1000) : null;
  const direto = doCharge(pi.latest_charge);
  if (direto) return direto;
  try {
    const completo = await stripe.paymentIntents.retrieve(
      pi.id,
      { expand: ["latest_charge"] },
      { timeout: TIMEOUT_STRIPE_MS },
    );
    const doRetrieve = doCharge(completo.latest_charge);
    if (doRetrieve) return doRetrieve;
  } catch (e) {
    logger.warn("[cobranca-falta] não deu para ler o Charge; usa a data do PaymentIntent", {
      paymentIntentId: pi.id,
      erro: (e as Error).message,
    });
  }
  return new Date(pi.created * 1000);
}

/**
 * Customers já usados em tentativas desta falta (registro durável gravado antes
 * de cada chamada à Stripe), mais o customer atual do cliente, sem repetição.
 * Erro de leitura sobe: sem o histórico completo, ninguém decide nada.
 */
export async function customersDaFalta(
  admin: Admin,
  eventoId: string,
  atual: string | null,
): Promise<string[]> {
  const { data, error } = await (
    admin as unknown as {
      from: (t: "brizu_tentativas_cobranca_falta") => {
        select: (c: string) => {
          eq: (
            c: string,
            v: string,
          ) => PromiseLike<{ data: Array<{ customer_id: string }> | null; error: unknown }>;
        };
      };
    }
  )
    .from("brizu_tentativas_cobranca_falta")
    .select("customer_id")
    .eq("event_id", eventoId);
  if (error) throw new Error("não deu para ler as tentativas da falta");
  const todos = new Set<string>((data ?? []).map((x) => x.customer_id));
  if (atual) todos.add(atual);
  return [...todos];
}

/**
 * Toda tentativa desta falta que ainda conta na Stripe: confirmada ou viva
 * (processing, requires_action...). Usado antes de cobrar de novo uma falta
 * 'failed' (achado do Codex): uma cobrança que chegou à Stripe DEPOIS de a
 * conferência liberar a falta não pode virar cobrança dupla.
 */
export async function tentativasQueContam(
  stripe: StripeDaConferencia,
  evento: { id: string; created_at: string },
  customerIds: string[],
  prazo?: number,
): Promise<PI[]> {
  const porId = new Map<string, PI>();
  // a lista de CADA customer já usado na falta é consistente (a busca não é)
  for (const customerId of customerIds) {
    for (const pi of await paymentIntentsDaFalta(stripe, customerId, evento as Evento, prazo)) {
      porId.set(pi.id, pi);
    }
  }
  for (const pi of await paymentIntentsPelaMetadata(stripe, evento.id, prazo)) {
    porId.set(pi.id, pi);
  }
  return [...porId.values()].filter((pi) => !RECUSADO_DE_VEZ.has(pi.status));
}

/**
 * PaymentIntents com vínculo PROVADO com a falta: metadata da loja e do
 * cliente iguais às do evento; customer do PI entre os customers DESTA falta
 * (registro durável das tentativas + o atual do cliente); e esse customer, na
 * Stripe, com a metadata desse cliente e dessa loja. Uma regra só para a
 * conferência e para a reabertura (achados do Codex). Erro da Stripe sobe;
 * customer inexistente (resource_missing) = não provado.
 */
async function comVinculoProvado(
  stripe: StripeDaConferencia,
  pis: PI[],
  alvo: { shop_id: string; client_id: string | null; customerIds: string[] },
): Promise<PI[]> {
  if (!alvo.client_id || alvo.customerIds.length === 0 || pis.length === 0) return [];
  const permitidos = new Set(alvo.customerIds);
  const doPi = (pi: PI) =>
    typeof pi.customer === "string" ? pi.customer : (pi.customer?.id ?? null);
  const confirmado = new Map<string, boolean>();
  const customerOk = async (id: string) => {
    if (!confirmado.has(id)) {
      let ok = false;
      try {
        const c = await stripe.customers.retrieve(id, undefined, { timeout: TIMEOUT_STRIPE_MS });
        const meta = (c as { metadata?: Record<string, string> }).metadata ?? {};
        ok =
          !(c as { deleted?: boolean }).deleted &&
          meta.dz23_client_id === alvo.client_id &&
          meta.dz23_shop_id === alvo.shop_id;
      } catch (e) {
        if ((e as { code?: string }).code !== "resource_missing") throw e;
      }
      confirmado.set(id, ok);
    }
    return confirmado.get(id) === true;
  };
  const provados: PI[] = [];
  for (const pi of pis) {
    const c = doPi(pi);
    if (
      c &&
      permitidos.has(c) &&
      pi.metadata?.dz23_shop_id === alvo.shop_id &&
      pi.metadata?.dz23_client_id === alvo.client_id &&
      (await customerOk(c))
    ) {
      provados.push(pi);
    }
  }
  return provados;
}

/**
 * Faltas que a própria conferência liberou ('failed', "nada cobrado") nos
 * últimos 7 dias: se uma cobrança daquela tentativa aparecer depois na Stripe
 * (pedido que demorou mais que a carência), a falta volta para 'pending' com o
 * PaymentIntent, e a conferência normal resolve. Nunca cobra.
 */
export async function reconferirLiberadas(
  deps: { admin: Admin; stripe: StripeDaConferencia },
  opcoes: { agora?: Date; limite?: number; prazo?: number } = {},
): Promise<{ reabertas: number; erros: number; semVinculo: number }> {
  const agora = opcoes.agora ?? new Date();
  const tamanho = opcoes.limite ?? 50;
  const desdeSete = new Date(agora.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  // rodízio sobre o TOTAL (achado do Codex): conta as liberadas e cada rodada
  // começa num deslocamento diferente, sem gravar nada na falta (gravar
  // renovaria updated_at e a espera de 1 hora para cobrar de novo)
  const { count, error: contaErr } = await deps.admin
    .from("barber_no_show_events")
    .select("id", { count: "exact", head: true })
    .eq("charge_status", "failed")
    .like("stripe_error", "conferido na Stripe em %nada cobrado")
    .gt("updated_at", desdeSete);
  if (contaErr) return { reabertas: 0, erros: 1, semVinculo: 0 };
  const total = count ?? 0;
  if (total === 0) return { reabertas: 0, erros: 0, semVinculo: 0 };
  const voltas = Math.floor(agora.getTime() / (10 * 60 * 1000));
  const desloc = total > tamanho ? (voltas * tamanho) % total : 0;
  const faixa = (de: number, ate: number) =>
    deps.admin
      .from("barber_no_show_events")
      .select("id, shop_id, client_id, created_at, updated_at, stripe_error")
      .eq("charge_status", "failed")
      // a marca da liberação pela conferência (com ou sem PaymentIntent recusado
      // gravado); mexer nela só faz reconferir, e reabrir exige cobrança viva
      .like("stripe_error", "conferido na Stripe em %nada cobrado")
      .gt("updated_at", desdeSete)
      // ordem estável pelo id, para o rodízio por deslocamento
      .order("id", { ascending: true })
      .range(de, ate);
  const { data, error } = await faixa(desloc, desloc + tamanho - 1);
  if (error) return { reabertas: 0, erros: 1, semVinculo: 0 };
  const lote = [...(data ?? [])];
  // o lote passou do fim: dá a volta e completa pelo começo
  const falta = Math.min(tamanho, total) - lote.length;
  if (falta > 0 && desloc > 0) {
    const { data: inicio, error: inicioErr } = await faixa(0, falta - 1);
    if (inicioErr) return { reabertas: 0, erros: 1, semVinculo: 0 };
    lote.push(...(inicio ?? []));
  }
  let reabertas = 0;
  let erros = 0;
  let semVinculo = 0;
  for (const evt of lote) {
    if (opcoes.prazo && Date.now() > opcoes.prazo) break;
    try {
      let customer: string | null = null;
      if (evt.client_id) {
        const { data: c } = await deps.admin
          .from("clients")
          .select("stripe_customer_id")
          .eq("id", evt.client_id)
          .eq("shop_id", evt.shop_id)
          .maybeSingle();
        customer = c?.stripe_customer_id ?? null;
      }
      const customerIds = await customersDaFalta(deps.admin, evt.id, customer);
      const contam = await tentativasQueContam(deps.stripe, evt, customerIds, opcoes.prazo);
      if (contam.length === 0) continue;
      // reabrir exige o MESMO vínculo provado da conferência (achado do Codex)
      const provados = await comVinculoProvado(deps.stripe, contam, {
        shop_id: evt.shop_id,
        client_id: evt.client_id,
        customerIds,
      });
      if (provados.length === 0) {
        const ids = contam.map((x) => `${x.id}=${x.status}`).join(", ");
        logger.error("[cobranca-falta] tentativa tardia sem vínculo provado numa falta liberada", {
          eventId: evt.id,
          ids,
        });
        // volta para 'pending' com a marca de conferência manual (achado do
        // Codex): entra na fila de alertas de TODA rodada (409 até alguém
        // resolver); a nova cobrança segue barrada por tentativasQueContam
        await deps.admin
          .from("barber_no_show_events")
          .update({
            charge_status: "pending",
            stripe_error: `reconferido em ${agora.toISOString()}: ${ids} apareceu na Stripe sem vínculo provado com a loja/cliente; conferir manualmente`,
          })
          .eq("id", evt.id)
          .eq("charge_status", "failed")
          .eq("updated_at", evt.updated_at);
        // caso de DINHEIRO para gente (409), não falha da rotina (500)
        semVinculo++;
        continue;
      }
      const pi = provados.find((x) => x.status === "succeeded") ?? provados[0];
      // compara-e-troca: só reabre se segue exatamente como foi lida
      const { data: rows } = await deps.admin
        .from("barber_no_show_events")
        .update({
          charge_status: "pending",
          stripe_payment_intent_id: pi.id,
          stripe_error: `reaberta em ${agora.toISOString()}: ${pi.id} (status=${pi.status}) apareceu na Stripe depois da liberação`,
        })
        .eq("id", evt.id)
        .eq("charge_status", "failed")
        .eq("updated_at", evt.updated_at)
        .select("id");
      if (rows && rows.length > 0) {
        reabertas++;
        logger.error("[cobranca-falta] cobrança tardia achada numa falta liberada: reaberta", {
          eventId: evt.id,
          paymentIntentId: pi.id,
        });
      }
    } catch (e) {
      erros++;
      logger.error("[cobranca-falta] reconferência de falta liberada falhou", {
        eventId: evt.id,
        erro: (e as Error).message,
      });
    }
  }
  return { reabertas, erros, semVinculo };
}

/**
 * Grava a decisão só se a falta segue como foi lida (pending + mesmo
 * updated_at). Devolve "ok", "mudou" ou "erro".
 */
async function gravarSeIgual(
  admin: Admin,
  evento: Evento,
  campos: CamposDaFalta,
): Promise<"ok" | "mudou" | "erro"> {
  const { data, error } = await admin
    .from("barber_no_show_events")
    .update(campos)
    .eq("id", evento.id)
    .eq("charge_status", "pending")
    .eq("updated_at", evento.updated_at)
    .select("id");
  if (error) {
    logger.error("[cobranca-falta] conferência não gravou", { eventId: evento.id });
    return "erro";
  }
  return data && data.length > 0 ? "ok" : "mudou";
}

/**
 * Confere UMA falta. `carenciaMs` só vale para o desfecho "nada cobrado": um
 * PaymentIntent confirmado ou recusado é decidido na hora.
 */
export async function conferirFalta(
  deps: { admin: Admin; stripe: StripeDaConferencia },
  eventoId: string,
  opcoes: { carenciaMs?: number; agora?: Date; prazo?: number } = {},
): Promise<ResultadoDaConferencia> {
  const { admin, stripe } = deps;
  const carenciaMs = opcoes.carenciaMs ?? CARENCIA_PADRAO_MS;
  const agora = opcoes.agora ?? new Date();
  const marca = agora.toISOString();

  const { data: lido, error: lerErr } = await admin
    .from("barber_no_show_events")
    .select(
      "id, shop_id, client_id, charge_amount, charge_status, stripe_payment_intent_id, stripe_error, created_at, updated_at",
    )
    .eq("id", eventoId)
    .maybeSingle();
  if (lerErr) return { eventoId, desfecho: "erro", motivo: "não deu para ler a falta" };
  if (!lido) return { eventoId, desfecho: "nao_pendente", status: null };
  const evento = lido as Evento;
  if (evento.charge_status !== "pending") {
    return { eventoId, desfecho: "nao_pendente", status: evento.charge_status };
  }
  const amountCents = Math.round(Number(evento.charge_amount ?? 0) * 100);

  // cliente DESTA loja (o mesmo filtro da cobrança)
  let cliente: { name: string | null; stripe_customer_id: string | null } | null = null;
  if (evento.client_id) {
    const { data, error } = await admin
      .from("clients")
      .select("name, stripe_customer_id")
      .eq("id", evento.client_id)
      .eq("shop_id", evento.shop_id)
      .maybeSingle();
    if (error) return { eventoId, desfecho: "erro", motivo: "não deu para ler o cliente" };
    cliente = data;
  }

  // gravação da marca que falhou ou perdeu a corrida não pode passar por
  // desfecho normal (achado do Codex): vira erro/mudou
  let falhaAoGravar: "ok" | "mudou" | "erro" = "ok";
  const conferirGravacao = (r: ResultadoDaConferencia): ResultadoDaConferencia =>
    falhaAoGravar === "erro"
      ? { eventoId, desfecho: "erro", motivo: "não deu para gravar a marca da conferência" }
      : falhaAoGravar === "mudou"
        ? { eventoId, desfecho: "mudou", motivo: "a falta mudou durante a conferência" }
        : r;

  // o que a Stripe tem desta falta
  let customerIds: string[] = [];
  const porId = new Map<string, PI>();
  try {
    if (evento.stripe_payment_intent_id) {
      let pi: PI | null = null;
      try {
        pi = await stripe.paymentIntents.retrieve(evento.stripe_payment_intent_id, undefined, {
          timeout: TIMEOUT_STRIPE_MS,
        });
      } catch (e) {
        // PaymentIntent gravado que não existe na Stripe (apagado, outra conta):
        // não trava a falta; a lista e a busca pela metadata decidem
        if ((e as { code?: string }).code !== "resource_missing") throw e;
        logger.warn("[cobranca-falta] PaymentIntent gravado não existe na Stripe", {
          eventId: evento.id,
        });
      }
      if (pi && pi.metadata?.dz23_event_id !== evento.id) {
        falhaAoGravar = await gravarSeIgual(admin, evento, {
          stripe_error: `conferido em ${marca}: o PaymentIntent gravado (${pi.id}) não é desta falta; conferir manualmente`,
        });
        return conferirGravacao({
          eventoId,
          desfecho: "conferencia_manual",
          motivo: `o PaymentIntent gravado (${pi.id}) não é desta falta`,
        });
      }
      if (pi) porId.set(pi.id, pi);
    }
    // customers já usados na falta (registro durável) + o atual do cliente.
    // A lista de cada um é a fonte CONSISTENTE: se falhar, a conferência não
    // decide nada (achado do Codex) — o erro sobe e a falta segue 'pending'
    customerIds = await customersDaFalta(admin, evento.id, cliente?.stripe_customer_id ?? null);
    for (const customerId of customerIds) {
      for (const pi of await paymentIntentsDaFalta(stripe, customerId, evento, opcoes.prazo)) {
        porId.set(pi.id, pi);
      }
    }
    // sempre: a busca pela metadata acha a cobrança mesmo sem o customer
    for (const pi of await paymentIntentsPelaMetadata(stripe, evento.id, opcoes.prazo))
      porId.set(pi.id, pi);
  } catch (e) {
    logger.error("[cobranca-falta] Stripe não respondeu na conferência", {
      eventId: evento.id,
      erro: (e as Error).message,
    });
    return { eventoId, desfecho: "erro", motivo: "a Stripe não respondeu; tente de novo" };
  }
  const pis = [...porId.values()];

  // 2) só conta como cobrança DESTA falta o PaymentIntent com vínculo provado
  // (achados do Codex): a regra única comVinculoProvado, contra os customers
  // desta falta (histórico durável + atual). Sem prova, nada automático: nem
  // 'paid', nem 'failed' — conferência manual.
  const vivosOuPagos = pis.filter((pi) => !RECUSADO_DE_VEZ.has(pi.status));
  let provadosIds: Set<string>;
  try {
    const provados = await comVinculoProvado(stripe, vivosOuPagos, {
      shop_id: evento.shop_id,
      client_id: evento.client_id,
      customerIds,
    });
    provadosIds = new Set(provados.map((x) => x.id));
  } catch (e) {
    logger.error("[cobranca-falta] não deu para conferir o customer na Stripe", {
      eventId: evento.id,
      erro: (e as Error).message,
    });
    return { eventoId, desfecho: "erro", motivo: "a Stripe não respondeu; tente de novo" };
  }
  const semProva = vivosOuPagos.filter((pi) => !provadosIds.has(pi.id));
  if (semProva.length > 0) {
    const ids = semProva.map((x) => `${x.id}=${x.status}`).join(", ");
    logger.error("[cobranca-falta] PaymentIntent da falta sem vínculo provado", {
      eventId: evento.id,
      ids,
    });
    falhaAoGravar = await gravarSeIgual(admin, evento, {
      stripe_error: `conferido em ${marca}: ${ids} sem vínculo provado com a loja/cliente desta falta; conferir manualmente`,
    });
    return conferirGravacao({
      eventoId,
      desfecho: "conferencia_manual",
      motivo: `sem vínculo provado: ${ids}`,
    });
  }

  const confirmados = pis.filter((pi) => pi.status === "succeeded");
  if (confirmados.length > 1) {
    const ids = confirmados.map((pi) => pi.id).join(", ");
    logger.error("[cobranca-falta] mais de uma cobrança confirmada para a mesma falta", {
      eventId: evento.id,
      ids,
    });
    falhaAoGravar = await gravarSeIgual(admin, evento, {
      stripe_error: `conferido em ${marca}: MAIS DE UMA cobrança confirmada (${ids}); estornar a sobra e conferir manualmente`,
    });
    return conferirGravacao({
      eventoId,
      desfecho: "conferencia_manual",
      motivo: `mais de uma cobrança: ${ids}`,
    });
  }

  // um confirmado e OUTRO ainda vivo (processing, requires_action...): o outro
  // pode virar uma segunda cobrança; ninguém decide sozinho
  const vivosAlemDoConfirmado = pis.filter(
    (x) => x.status !== "succeeded" && !RECUSADO_DE_VEZ.has(x.status),
  );
  if (confirmados.length === 1 && vivosAlemDoConfirmado.length > 0) {
    const ids = vivosAlemDoConfirmado.map((x) => `${x.id}=${x.status}`).join(", ");
    falhaAoGravar = await gravarSeIgual(admin, evento, {
      stripe_error: `conferido em ${marca}: ${confirmados[0].id} confirmado e outra tentativa ainda viva (${ids}); conferir manualmente`,
    });
    return conferirGravacao({
      eventoId,
      desfecho: "conferencia_manual",
      motivo: `cobrança confirmada e outra em andamento: ${ids}`,
    });
  }

  if (confirmados.length === 1) {
    const pi = confirmados[0];
    const recebido = pi.amount_received || pi.amount;
    if (recebido !== amountCents || pi.currency !== "brl") {
      falhaAoGravar = await gravarSeIgual(admin, evento, {
        stripe_error: `conferido em ${marca}: ${pi.id} confirmado com valor ${recebido} ${pi.currency}, a falta vale ${amountCents} brl; conferir manualmente`,
      });
      return conferirGravacao({
        eventoId,
        desfecho: "conferencia_manual",
        motivo: "valor cobrado não confere",
      });
    }
    let cobradoEm: Date;
    try {
      cobradoEm = await momentoDaCobranca(stripe, pi);
    } catch {
      cobradoEm = new Date(pi.created * 1000);
    }
    const gravou = await gravarSeIgual(admin, evento, {
      charge_status: "paid",
      stripe_payment_intent_id: pi.id,
      charged_at: cobradoEm.toISOString(),
      stripe_error: marcaReceitaALancar(pi.id),
    });
    if (gravou === "erro") return { eventoId, desfecho: "erro", motivo: "não deu para gravar" };
    if (gravou === "mudou") {
      return { eventoId, desfecho: "mudou", motivo: "a falta mudou durante a conferência" };
    }
    // só quem ganhou a gravação lança a receita (uma vez)
    const lancou = await concluirReceitaDaFalta(admin, {
      shopId: evento.shop_id,
      amountCents,
      descricao: `Cobrança de falta conferida na Stripe — ${cliente?.name ?? "cliente"}`,
      eventoId: evento.id,
      piId: pi.id,
      cobradoEm,
    });
    return { eventoId, desfecho: "pago", paymentIntentId: pi.id, financeiroPendente: !lancou };
  }

  // tentativa parada esperando o cliente (3DS) ou confirmação há mais de 24 h:
  // cobrança fora da sessão não termina sozinha. Cancelar na Stripe só IMPEDE a
  // cobrança; se ela já tiver virado outra coisa, o cancelamento falha e a
  // falta segue para a próxima conferência.
  const PARADA_MS = 24 * 60 * 60 * 1000;
  for (const pi of pis) {
    const parada = agora.getTime() - pi.created * 1000 > PARADA_MS;
    if (parada && (pi.status === "requires_action" || pi.status === "requires_confirmation")) {
      try {
        const cancelado = await stripe.paymentIntents.cancel(pi.id, undefined, {
          timeout: TIMEOUT_STRIPE_MS,
        });
        porId.set(cancelado.id, cancelado);
        logger.warn("[cobranca-falta] tentativa parada há mais de 24 h cancelada na Stripe", {
          eventId: evento.id,
          paymentIntentId: pi.id,
        });
      } catch (e) {
        logger.error("[cobranca-falta] não deu para cancelar a tentativa parada", {
          eventId: evento.id,
          paymentIntentId: pi.id,
          erro: (e as Error).message,
        });
      }
    }
  }
  const atuais = [...porId.values()];
  const emAndamento = atuais.filter((pi) => !RECUSADO_DE_VEZ.has(pi.status));
  // em processamento há mais de 24 h: pede gente (não dá para cancelar)
  // qualquer tentativa ainda viva há mais de 24 h (processing, requires_capture
  // ou o que o cancelamento não resolveu): pede gente, não fica em silêncio
  const travadas = emAndamento.filter((pi) => agora.getTime() - pi.created * 1000 > PARADA_MS);
  if (travadas.length > 0) {
    const ids = travadas.map((x) => x.id).join(", ");
    // alerta a CADA rodada enquanto não se resolver (achado do Codex): a rota
    // responde 409 (dinheiro para gente), separado do 500 (rotina falhou)
    falhaAoGravar = await gravarSeIgual(admin, evento, {
      // sem o sufixo "conferir manualmente": a falta segue na fila do cron (o
      // PaymentIntent pode se resolver sozinho em dias)
      stripe_error: `conferido em ${marca}: ${ids} em andamento há mais de 24 h; acompanhar na Stripe`,
    });
    return conferirGravacao({
      eventoId,
      desfecho: "conferencia_manual",
      motivo: `processando há mais de 24 h: ${ids}`,
    });
  }
  if (emAndamento.length > 0) {
    const pi = emAndamento[0];
    // grava o PaymentIntent (se faltava) e a hora da conferência: a marca também
    // faz a falta ir para o fim da fila do cron
    falhaAoGravar = await gravarSeIgual(admin, evento, {
      ...(evento.stripe_payment_intent_id ? {} : { stripe_payment_intent_id: pi.id }),
      stripe_error: `conferido em ${marca}: ${pi.id} ainda em andamento na Stripe (status=${pi.status})`,
    });
    return conferirGravacao({
      eventoId,
      desfecho: "em_andamento",
      motivo: `status=${pi.status}`,
      paymentIntentId: pi.id,
    });
  }

  // nenhum PaymentIntent vivo: só depois da carência dá para dizer que nada foi cobrado
  if (!(await faltaParadaHa(admin, evento.id, carenciaMs))) {
    return {
      eventoId,
      desfecho: "em_andamento",
      motivo: "cobrança recente: aguardando alguns minutos antes de concluir",
    };
  }
  const motivo =
    atuais.length > 0
      ? `conferido na Stripe em ${marca}: tentativa recusada (${atuais.map((pi) => `${pi.id}=${pi.status}`).join(", ")}); nada cobrado`
      : `conferido na Stripe em ${marca}: nenhuma cobrança encontrada; nada cobrado`;
  const gravou = await gravarSeIgual(admin, evento, {
    charge_status: "failed",
    stripe_error: motivo,
    // PaymentIntent gravado que não existe na Stripe: o ponteiro órfão sai
    // junto (achado do Codex), senão a próxima cobrança tropeça nele
    ...(evento.stripe_payment_intent_id && !porId.has(evento.stripe_payment_intent_id)
      ? { stripe_payment_intent_id: null }
      : {}),
  });
  if (gravou === "erro") return { eventoId, desfecho: "erro", motivo: "não deu para gravar" };
  if (gravou === "mudou") {
    return { eventoId, desfecho: "mudou", motivo: "a falta mudou durante a conferência" };
  }
  return { eventoId, desfecho: "falhou", motivo };
}

/**
 * Retoma o lançamento no razão das faltas 'paid' que ficaram com a marca
 * "receita a lançar" (processo caiu, razão fora do ar). Idempotente.
 */
export async function lancarReceitasPendentes(
  admin: Admin,
  opcoes: { limite?: number; carenciaMs?: number; agora?: Date; prazo?: number } = {},
): Promise<{ lancadas: number; pendentes: number; revisao: number }> {
  const carenciaMs = opcoes.carenciaMs ?? CARENCIA_PADRAO_MS;
  const agora = opcoes.agora ?? new Date();
  const { data, error } = await admin
    .from("barber_no_show_events")
    .select(
      "id, shop_id, client_id, charge_amount, charged_at, stripe_payment_intent_id, stripe_error",
    )
    .eq("charge_status", "paid")
    .like("stripe_error", "receita a lançar no razão (%")
    // a cobrança que acabou de gravar 'paid' ainda está lançando: espera a carência
    .lt("updated_at", new Date(agora.getTime() - carenciaMs).toISOString())
    .order("updated_at", { ascending: true })
    .limit(opcoes.limite ?? 50);
  if (error) {
    logger.error("[cobranca-falta] não deu para listar receitas a lançar");
    return { lancadas: 0, pendentes: 1, revisao: 0 };
  }
  let lancadas = 0;
  let pendentes = 0;
  let revisao = 0;
  for (const evt of data ?? []) {
    if (opcoes.prazo && Date.now() > opcoes.prazo) break;
    const piId = evt.stripe_payment_intent_id;
    // a marca tem de ser a do PaymentIntent gravado no evento
    const marcaOk =
      !!piId &&
      (evt.stripe_error === marcaReceitaALancar(piId) ||
        !!evt.stripe_error?.startsWith(`${marcaReceitaALancar(piId)} | `));
    if (!piId || !marcaOk) {
      // marca que não é a do PaymentIntent gravado: não lança nada; troca por
      // uma marca de revisão manual (sai desta fila, não trava o cron em 500)
      logger.error("[cobranca-falta] marca de receita divergente do PaymentIntent", {
        eventId: evt.id,
      });
      await admin
        .from("barber_no_show_events")
        .update({ stripe_error: `revisão manual da receita: ${evt.stripe_error}` })
        .eq("id", evt.id)
        .eq("stripe_error", evt.stripe_error ?? "");
      revisao++;
      continue;
    }
    try {
      let nome = "cliente";
      if (evt.client_id) {
        const { data: c } = await admin
          .from("clients")
          .select("name")
          .eq("id", evt.client_id)
          .eq("shop_id", evt.shop_id)
          .maybeSingle();
        nome = c?.name ?? nome;
      }
      const ok = await concluirReceitaDaFalta(admin, {
        shopId: evt.shop_id,
        amountCents: Math.round(Number(evt.charge_amount ?? 0) * 100),
        descricao: `Cobrança de falta — ${nome}`,
        eventoId: evt.id,
        piId,
        cobradoEm: evt.charged_at ? new Date(evt.charged_at) : undefined,
        marcaAtual: evt.stripe_error ?? undefined,
      });
      if (ok) {
        lancadas++;
      } else {
        // receita divergente (marca de revisão gravada) é caso de dinheiro
        // para gente (409), não falha da rotina (achado do DeepSeek)
        const { data: agoraEvt } = await admin
          .from("barber_no_show_events")
          .select("stripe_error")
          .eq("id", evt.id)
          .maybeSingle();
        if (agoraEvt?.stripe_error?.startsWith("revisão manual da receita")) revisao++;
        else pendentes++;
      }
    } catch (e) {
      pendentes++;
      logger.error("[cobranca-falta] retomada da receita falhou", {
        eventId: evt.id,
        erro: (e as Error).message,
      });
    }
  }
  return { lancadas, pendentes, revisao };
}

/**
 * Varredura do cron: as faltas 'pending' paradas há mais que a carência, das
 * mais antigas para as mais novas, e depois as receitas a lançar. Cada falta é
 * conferida à parte: erro (ou exceção) numa não para as outras, e a falta com
 * erro ganha uma marca que a manda para o fim da fila.
 */
export async function conferirFaltasPendentes(
  deps: { admin: Admin; stripe: StripeDaConferencia },
  opcoes: { limite?: number; carenciaMs?: number; agora?: Date; prazoMs?: number } = {},
): Promise<{
  conferidas: number;
  resultados: ResultadoDaConferencia[];
  erroNaLista?: boolean;
  /** o prazo acabou com trabalho por fazer: a rodada NÃO terminou (rota = 500) */
  rodadaIncompleta?: boolean;
  /** faltas pagas que pedem gente (receita divergente, segunda cobrança) */
  pagasEmRevisao: number;
  receitas: { lancadas: number; pendentes: number; revisao: number };
  liberadas: { reabertas: number; erros: number; semVinculo: number };
}> {
  const carenciaMs = opcoes.carenciaMs ?? CARENCIA_PADRAO_MS;
  const agora = opcoes.agora ?? new Date();
  // lote pequeno e prazo: cabe no timeout do pg_net (55 s); o resto fica para
  // a próxima rodada (cada passo é idempotente)
  const limite = opcoes.limite ?? 20;
  const prazo = Date.now() + (opcoes.prazoMs ?? 40_000);
  // 1) alertas de dinheiro em aberto (conferência manual, tentativa viva há
  // dias): entram em TODA rodada, sem carência (achado do Codex) — gravar a
  // marca renova updated_at, e a carência os tiraria da rodada seguinte
  // Em RODÍZIO (achado do Codex): a marca do alerta não muda entre rodadas,
  // então "os primeiros N" seriam sempre os mesmos; conta o total e cada
  // rodada começa num deslocamento diferente (dando a volta no fim)
  const filtroAlerta =
    "stripe_error.like.*conferir manualmente,stripe_error.like.*acompanhar na Stripe";
  const { count: totalAlertas, error: contaAlertasErr } = await deps.admin
    .from("barber_no_show_events")
    .select("id", { count: "exact", head: true })
    .eq("charge_status", "pending")
    .or(filtroAlerta);
  const faixaAlertas = (de: number, ate: number) =>
    deps.admin
      .from("barber_no_show_events")
      .select("id")
      .eq("charge_status", "pending")
      .or(filtroAlerta)
      .order("id", { ascending: true })
      .range(de, ate);
  let alertas: Array<{ id: string }> = [];
  let alertasErr: unknown = contaAlertasErr;
  const nAlertas = totalAlertas ?? 0;
  if (!alertasErr && nAlertas > 0) {
    const voltas = Math.floor(agora.getTime() / (10 * 60 * 1000));
    const desloc = nAlertas > limite ? (voltas * limite) % nAlertas : 0;
    const primeira = await faixaAlertas(desloc, desloc + limite - 1);
    alertasErr = primeira.error;
    alertas = [...(primeira.data ?? [])];
    const falta = Math.min(limite, nAlertas) - alertas.length;
    if (!alertasErr && falta > 0 && desloc > 0) {
      const volta = await faixaAlertas(0, falta - 1);
      alertasErr = volta.error;
      alertas.push(...(volta.data ?? []));
    }
  }
  // 2) as demais 'pending', só depois da carência (pedido pode estar em voo)
  const { data: comuns, error: comunsErr } = await deps.admin
    .from("barber_no_show_events")
    .select("id")
    .eq("charge_status", "pending")
    .lt("updated_at", new Date(agora.getTime() - carenciaMs).toISOString())
    .order("updated_at", { ascending: true })
    .limit(limite);
  const error = alertasErr || comunsErr;
  const ids = [...new Set([...(alertas ?? []), ...(comuns ?? [])].map((x) => x.id))];
  const resultados: ResultadoDaConferencia[] = [];
  let incompleta = false;
  if (error) logger.error("[cobranca-falta] não deu para listar as faltas pendentes");
  for (const id of ids) {
    if (Date.now() > prazo) {
      // prazo esgotado com faltas por conferir: nunca passa por sucesso
      // (achado do Codex); as que sobraram entram na próxima rodada
      incompleta = true;
      break;
    }
    let r: ResultadoDaConferencia;
    try {
      r = await conferirFalta(deps, id, { carenciaMs, agora, prazo });
    } catch (e) {
      // o motivo aparece na tela de proteção: o texto original fica só no log
      logger.error("[cobranca-falta] conferência interrompida", {
        eventId: id,
        erro: semDadoPessoal(e instanceof Error ? e.message : String(e)),
      });
      r = { eventoId: id, desfecho: "erro", motivo: "erro inesperado; a próxima tenta de novo" };
    }
    if (r.desfecho === "erro") {
      // só a marca (a falta segue 'pending'), e NUNCA por cima de um alerta de
      // dinheiro em aberto (achado do Codex): a falta com "conferir
      // manualmente" ou "acompanhar na Stripe" fica como está e segue na fila
      // de alertas de toda rodada. Nos demais casos, compara-e-troca sobre a
      // marca lida.
      try {
        const { data: atual } = await deps.admin
          .from("barber_no_show_events")
          .select("stripe_error")
          .eq("id", id)
          .eq("charge_status", "pending")
          .maybeSingle();
        const marcaAtual = atual?.stripe_error ?? null;
        const ehAlerta =
          !!marcaAtual &&
          (marcaAtual.endsWith("conferir manualmente") ||
            marcaAtual.endsWith("acompanhar na Stripe"));
        if (atual && !ehAlerta) {
          const gravar = deps.admin
            .from("barber_no_show_events")
            .update({ stripe_error: `conferência falhou em ${agora.toISOString()}: ${r.motivo}` })
            .eq("id", id)
            .eq("charge_status", "pending");
          await (marcaAtual === null
            ? gravar.is("stripe_error", null)
            : gravar.eq("stripe_error", marcaAtual));
        }
      } catch {
        // a marca de erro é só diagnóstico: falhar aqui não muda o desfecho
      }
    }
    resultados.push(r);
  }
  let liberadas = { reabertas: 0, erros: 0, semVinculo: 0 };
  try {
    // toda rodada, em lote pequeno e só se sobrar prazo (não depende do minuto
    // do relógio: um disparo atrasado não pula a reconferência)
    if (Date.now() >= prazo) incompleta = true;
    else {
      liberadas = await reconferirLiberadas(deps, { agora, prazo, limite: 10 });
    }
  } catch (e) {
    liberadas = { reabertas: 0, erros: 1, semVinculo: 0 };
    logger.error("[cobranca-falta] reconferência das liberadas falhou", {
      erro: (e as Error).message,
    });
  }
  let receitas = { lancadas: 0, pendentes: 0, revisao: 0 };
  try {
    if (Date.now() >= prazo) incompleta = true;
    else {
      receitas = await lancarReceitasPendentes(deps.admin, { carenciaMs, agora, prazo });
    }
  } catch (e) {
    receitas = { lancadas: 0, pendentes: 1, revisao: 0 };
    logger.error("[cobranca-falta] retomada das receitas falhou", { erro: (e as Error).message });
  }
  // faltas JÁ PAGAS que pedem gente (receita divergente, segunda cobrança):
  // contadas em toda rodada para o alerta não sumir (achado do DeepSeek)
  let pagasEmRevisao = 0;
  {
    const { count, error: contaErr } = await deps.admin
      .from("barber_no_show_events")
      .select("id", { count: "exact", head: true })
      .eq("charge_status", "paid")
      .or("stripe_error.like.revisão manual da receita*,stripe_error.like.*conferir manualmente");
    if (contaErr) incompleta = true;
    else pagasEmRevisao = count ?? 0;
  }
  return {
    conferidas: resultados.length,
    resultados,
    pagasEmRevisao,
    ...(error ? { erroNaLista: true } : {}),
    ...(incompleta || Date.now() > prazo ? { rodadaIncompleta: true } : {}),
    receitas,
    liberadas,
  };
}
