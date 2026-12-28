/**
 * Cobrança online do cliente final pela subconta da loja (plano B11, fatia 1).
 * docs/planos/cobranca-cliente-final.md
 *
 * O cliente paga ao agendar (cartão ou Pix), o valor integral ou o sinal conforme
 * a política da loja; o dinheiro vai para a subconta Express da loja (destination
 * charge com on_behalf_of) e a taxa do Brizu é retida como application fee.
 *
 * Regras de dinheiro:
 * - o valor sai do banco (preço gravado no agendamento), nunca do navegador;
 * - cada tentativa é uma RODADA: uma linha em customer_payments criada PENDING antes
 *   da Stripe, com chave única (shop_id, idempotency_key) e os parâmetros exatos da
 *   sessão congelados (stripe_checkout_params). Repetir a rodada envia à Stripe o
 *   mesmo corpo com a mesma chave, então a Stripe devolve a mesma sessão;
 * - só a rodada com o valor, a taxa e a subconta de agora é reaproveitada; qualquer
 *   outra ainda viva é recuperada e expirada antes de abrir a próxima, para nunca
 *   haver duas sessões pagáveis do mesmo agendamento;
 * - "pago" só pelo webhook assinado (fatia 2); aqui nada vira PAID.
 *
 * Autorização: usa o cliente de serviço, então exige o `Solicitante` que o
 * chamador provou (sessão do cliente ou fluxo do agendamento). Agendamento de
 * outra loja ou de outro cliente responde "inexistente", sem tocar na Stripe.
 */
import { randomUUID } from "node:crypto";
import { ambienteDoProcesso, lerAmbiente } from "@/lib/config/ambiente.server";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";
import { recusaDoPix } from "@/lib/financeiro/billing/pix-automatico";
import { ambienteStripe, origemDoCheckout } from "@/lib/financeiro/stripe.server";
import { vendaOnlineLiberada } from "@/lib/financeiro/venda-online-liberada.server";
import { computePlatformFeeCents, type PlatformFeeConfig } from "@/lib/financeiro/payments.server";

/** Menor valor que a Stripe cobra em BRL (R$ 0,50). */
export const MINIMO_STRIPE_BRL_CENTAVOS = 50;
/** Prazo que o cliente tem para pagar. */
export const PRAZO_PARA_PAGAR_MS = 30 * 60 * 1000;
/** A Stripe exige expires_at a pelo menos 30 min da criação: folga para a ida e volta. */
const VALIDADE_DA_SESSAO_MS = PRAZO_PARA_PAGAR_MS + 2 * 60 * 1000;
/** Folga do relógio entre o Brizu e a Stripe ao julgar se uma sessão já venceu. */
const FOLGA_RELOGIO_MS = 60 * 1000;
/**
 * Quanto a reserva do horário (fatia 3) tem de durar no mínimo: enquanto a sessão
 * puder ser paga, mais a folga do relógio. Liberar antes venderia o horário duas vezes.
 */
export const RESERVA_MINIMA_DO_HORARIO_MS = VALIDADE_DA_SESSAO_MS + FOLGA_RELOGIO_MS;
/** Sessão com menos tempo que isto não é entregue ao cliente: abre-se outra. */
const TEMPO_MINIMO_PARA_PAGAR_MS = 5 * 60 * 1000;

type PoliticaDeCobranca =
  | { tipo: "NONE" }
  | { tipo: "FULL" }
  | { tipo: "DEPOSIT"; deposito: "PERCENTAGE" | "FIXED"; valor: number };

/**
 * Quanto cobrar online, em centavos, a partir do preço do serviço (em centavos).
 * 0 = nada a cobrar online. O sinal nunca passa do preço; valores abaixo do
 * mínimo da Stripe não são cobrados online (a loja cobra no local).
 */
export function valorACobrar(precoCentavos: number, politica: PoliticaDeCobranca): number {
  if (!Number.isInteger(precoCentavos) || precoCentavos <= 0) return 0;
  let valor = 0;
  if (politica.tipo === "FULL") valor = precoCentavos;
  else if (politica.tipo === "DEPOSIT") {
    if (!(politica.valor > 0)) return 0;
    valor =
      politica.deposito === "PERCENTAGE"
        ? Math.round((precoCentavos * Math.min(politica.valor, 100)) / 100)
        : Math.round(politica.valor * 100); // deposit_value é numeric(12,2), em reais
    valor = Math.min(valor, precoCentavos);
  }
  return valor >= MINIMO_STRIPE_BRL_CENTAVOS ? valor : 0;
}

/** Política da loja a partir da linha de tenant_payment_accounts. */
export function politicaDaLoja(linha: {
  policy_type: string;
  deposit_type: string | null;
  deposit_value: number | string | null;
}): PoliticaDeCobranca {
  if (linha.policy_type === "FULL") return { tipo: "FULL" };
  if (
    linha.policy_type === "DEPOSIT" &&
    (linha.deposit_type === "PERCENTAGE" || linha.deposit_type === "FIXED")
  ) {
    return { tipo: "DEPOSIT", deposito: linha.deposit_type, valor: Number(linha.deposit_value) };
  }
  return { tipo: "NONE" };
}

/**
 * Taxa do Brizu sobre `valor`, ou null se a configuração for inválida. Lê e
 * valida o texto das variáveis uma vez só e calcula sobre essa mesma leitura:
 * platformFeeConfig() trata valores quebrados (ou em minúsculas) como "sem taxa",
 * o que aqui cobraria sem a taxa esperada.
 */
export function taxaDaPlataforma(valor: number): number | null {
  // vazio e ausente já davam o mesmo aqui ("" cai em NONE ou em 0)
  const modo = (lerAmbiente("PLATFORM_FEE_MODE") ?? "NONE").trim().toUpperCase();
  const pctTexto = (lerAmbiente("PLATFORM_FEE_PERCENTAGE") ?? "").trim();
  const fixoTexto = (lerAmbiente("PLATFORM_FEE_FIXED_CENTS") ?? "").trim();
  const pct = pctTexto === "" ? 0 : Number(pctTexto);
  const fixo = fixoTexto === "" ? 0 : Number(fixoTexto);
  const pctOk = Number.isFinite(pct) && pct >= 0 && pct < 100;
  const fixoOk = Number.isInteger(fixo) && fixo >= 0;
  let config: PlatformFeeConfig;
  switch (modo) {
    case "NONE":
    case "":
      config = { type: "NONE" };
      break;
    case "PERCENTAGE":
      if (!(pctOk && pct > 0)) return null;
      config = { type: "PERCENTAGE", percentage: pct };
      break;
    case "FIXED":
      if (!(fixoOk && fixo > 0)) return null;
      config = { type: "FIXED", fixedCents: fixo };
      break;
    case "PERCENTAGE_FIXED":
      if (!(pctOk && fixoOk && (pct > 0 || fixo > 0))) return null;
      config = { type: "PERCENTAGE_FIXED", percentage: pct, fixedCents: fixo };
      break;
    default:
      return null;
  }
  const taxa = computePlatformFeeCents(valor, config);
  // a loja tem de receber alguma coisa e a Stripe só aceita inteiro >= 0
  if (!Number.isInteger(taxa) || taxa < 0 || taxa >= valor) return null;
  return taxa;
}

/** Endereço público do Brizu para a volta do Checkout (nunca vem do pedido). */
/**
 * Marca da página de pagamento da Stripe para esta sessão (branding_settings,
 * API 2025-09-30+): nome da loja (quem recebe, on_behalf_of) e, com o site em
 * https, o ícone do Brizu. Sem isso a página mostra o nome e o ícone da conta da
 * plataforma, que é compartilhada com outros sites e não pode ser renomeada.
 */
export function marcaDoCheckout(
  site: string,
  nomeDaLoja: string | null,
): NonNullable<Stripe.Checkout.SessionCreateParams["branding_settings"]> {
  const nome = (nomeDaLoja ?? "").trim().slice(0, 100) || "Brizu";
  // campo omitido herda o da conta (marca DZ23): cores, ícone e logo vão sempre
  // que possível. Cores de src/lib/infra/marca.ts (creme e marinho).
  const imagem = `${site}/brand/icon-512.png`;
  return {
    display_name: nome,
    background_color: "#F7F4EF",
    button_color: "#141B2D",
    // a Stripe busca a imagem pela internet: só com endereço público https
    ...(site.startsWith("https://")
      ? {
          icon: { type: "url" as const, url: imagem },
          logo: { type: "url" as const, url: imagem },
        }
      : {}),
  };
}

function enderecoDoSite(): string {
  // origemDoCheckout() já normaliza (https; http só em localhost). Sem nada
  // configurado usa o endereço da marca; configurado mas inválido, LANÇA (falha
  // fechado: melhor recusar a cobrança do que mandar o cliente para outro ambiente).
  return origemDoCheckout();
}

/**
 * Chave de produção (dinheiro real) fora do servidor de produção: recusa. Evita que
 * um teste local ou um script crie cobrança real em subconta de loja.
 */
export function stripeDeProducaoBloqueada(env = ambienteDoProcesso()): boolean {
  if (env["NODE_ENV"] === "production") return false;
  // qualquer variável de onde o cliente da Stripe pode tirar a chave (payments.server
  // e stripe.server): basta uma de produção para recusar, seja qual for STRIPE_ENV
  const chaves = ["STRIPE_SECRET_KEY", "STRIPE_LIVE_API_KEY", "STRIPE_SANDBOX_API_KEY"];
  const algumaDeProducao = chaves.some((nome) => {
    const v = (env[nome] ?? "").trim();
    return v.startsWith("sk_live_") || v.startsWith("rk_live_");
  });
  if (algumaDeProducao) return true;
  try {
    // o MESMO env recebido (antes ambienteStripe lia o processo por conta própria)
    return ambienteStripe(env) === "live";
  } catch {
    // STRIPE_ENV inválido: na dúvida, bloqueia (trava de segurança nunca estoura)
    return true;
  }
}

export type ResultadoCobranca =
  | { tipo: "sem_cobranca" }
  | { tipo: "ja_pago" }
  | { tipo: "checkout"; url: string; pagamentoId: string; valorCentavos: number }
  | {
      tipo: "indisponivel";
      motivo:
        | "agendamento_inexistente"
        | "agendamento_encerrado"
        | "subconta_inativa"
        | "sem_meio"
        | "termos_pendentes"
        | "taxa_invalida"
        | "stripe_producao_bloqueada"
        | "tentar_de_novo";
    };

/** Quem pede, já provado pelo chamador: a loja do agendamento e o cliente dono dele. */
export type Solicitante = { lojaId: string; clienteId: string };

type Dependencias = {
  stripe: Pick<Stripe, "checkout">;
  agora?: () => number;
};

type Rodada = {
  id: string;
  status: string;
  provider: string;
  idempotency_key: string | null;
  provider_checkout_url: string | null;
  provider_checkout_session_id: string | null;
  amount_cents: number;
  platform_fee_cents: number | null;
  stripe_destination_account: string | null;
  stripe_checkout_params: unknown;
  created_at: string;
};

const TENTAR_DE_NOVO = { tipo: "indisponivel", motivo: "tentar_de_novo" } as const;

/** A Stripe não deixa uma sessão do Checkout viver mais que 24 h. */
const VALIDADE_MAXIMA_STRIPE_MS = 24 * 60 * 60 * 1000;

/**
 * Até quando a sessão da rodada pode ser paga na Stripe (ms); NaN = desconhecido.
 * Só o expires_at congelado vale. Sem ele (linha antiga), uma rodada com sessão
 * conhecida conta como desconhecida (é consultada e encerrada na Stripe) e uma
 * sem sessão só é dada como morta depois do máximo da Stripe.
 */
function validadeDaRodada(l: Rodada): number {
  const params = l.stripe_checkout_params as { expires_at?: unknown } | null;
  if (params && typeof params.expires_at === "number") return params.expires_at * 1000;
  if (l.provider_checkout_session_id) return Number.NaN;
  return Date.parse(l.created_at) + VALIDADE_MAXIMA_STRIPE_MS;
}

/** O corpo congelado cobra exatamente o que as colunas da rodada dizem? */
function corpoBateComARodada(p: Stripe.Checkout.SessionCreateParams, l: Rodada): boolean {
  const item = p.line_items?.length === 1 ? p.line_items[0] : undefined;
  const pi = p.payment_intent_data;
  return (
    p.mode === "payment" &&
    item?.quantity === 1 &&
    item.price_data?.currency === "brl" &&
    item.price_data.unit_amount === l.amount_cents &&
    !!l.stripe_destination_account &&
    pi?.transfer_data?.destination === l.stripe_destination_account &&
    pi.on_behalf_of === l.stripe_destination_account &&
    (pi.application_fee_amount ?? 0) === (l.platform_fee_cents ?? 0) &&
    p.client_reference_id === l.id &&
    p.metadata?.brizu_pagamento === l.id
  );
}

/** A Stripe recusou a marca da sessão (branding_settings: imagem, cor, nome). */
export function recusaDaMarca(e: unknown): boolean {
  const x = e as { statusCode?: number; param?: string; message?: string } | null;
  if (!x || x.statusCode !== 400) return false;
  return (x.param ?? "").startsWith("branding_settings") || /branding/i.test(x.message ?? "");
}

/**
 * Corpo alternativo quando a Stripe recusa algo que não muda o dinheiro:
 *  - subconta sem Pix ativo: segue só com cartão;
 *  - marca recusada (ex.: imagem fora do ar): segue sem branding_settings.
 * Valor, destino, taxa e metadados ficam iguais (corpoBateComARodada continua).
 */
export function corpoAlternativo(
  params: Stripe.Checkout.SessionCreateParams,
  e: unknown,
): { params: Stripe.Checkout.SessionCreateParams; sufixo: string } | null {
  const tipos = params.payment_method_types ?? [];
  if (tipos.includes("pix") && tipos.includes("card") && recusaDoPix(e)) {
    const { payment_method_options: _semPix, ...semOpcoesPix } = params;
    return { params: { ...semOpcoesPix, payment_method_types: ["card"] }, sufixo: "cartao" };
  }
  if (params.branding_settings && recusaDaMarca(e)) {
    const { branding_settings: _semMarca, ...semMarca } = params;
    return { params: semMarca, sufixo: "sem-marca" };
  }
  return null;
}

type Recuperacao =
  | { tipo: "sessao"; sessao: Stripe.Checkout.Session }
  | { tipo: "inexistente" }
  | { tipo: "erro" };

/**
 * Pede à Stripe a sessão da rodada com o corpo congelado e a mesma chave: se ela
 * já existia, a Stripe devolve a mesma; se não, cria agora. Um 400 de validação
 * (fora o erro de idempotência) prova que nenhuma sessão foi criada com essa chave.
 */
async function sessaoDaRodada(
  stripe: Dependencias["stripe"],
  shopId: string,
  l: Rodada,
  agora: number,
): Promise<Recuperacao> {
  const params = l.stripe_checkout_params as Stripe.Checkout.SessionCreateParams | null;
  if (!params || !l.idempotency_key) return { tipo: "erro" };
  if (!corpoBateComARodada(params, l)) {
    // corpo gravado diverge das colunas: nunca reenviar dinheiro adulterado
    logger.error("[cobranca-cliente] corpo congelado diverge da rodada", { pagamento: l.id });
    return { tipo: "erro" };
  }
  let atual = params;
  let chaveAtual: string = l.idempotency_key;
  try {
    // no máximo duas trocas (sem Pix, sem marca); cada uma fica congelada na
    // rodada (corpo e chave) ANTES de criar, para toda repetição usar a mesma
    for (let troca = 0; ; troca += 1) {
      try {
        return {
          tipo: "sessao",
          sessao: await stripe.checkout.sessions.create(atual, {
            idempotencyKey: `cliente:${shopId}:${chaveAtual}`,
          }),
        };
      } catch (e) {
        const outra = troca < 2 ? corpoAlternativo(atual, e) : null;
        if (!outra) throw e;
        const novaChave: string = `${chaveAtual}:${outra.sufixo}`;
        const { data, error } = await supabaseAdmin
          .from("customer_payments")
          .update({
            stripe_checkout_params: outra.params as unknown as Json,
            idempotency_key: novaChave,
            updated_at: new Date(agora).toISOString(),
          })
          .eq("id", l.id)
          .eq("status", "PENDING")
          .eq("idempotency_key", chaveAtual)
          .select("id");
        if (error || (data ?? []).length !== 1) return { tipo: "erro" };
        l.stripe_checkout_params = outra.params;
        l.idempotency_key = novaChave;
        chaveAtual = novaChave;
        atual = outra.params;
      }
    }
  } catch (e) {
    const erro = e as { type?: string; statusCode?: number; message?: string };
    // credencial recusada/sem permissão é configuração ERRADA (correção 2b): vira
    // "erro" (TENTAR_DE_NOVO: mantém a reserva e NUNCA orienta pagar no local nem
    // abre outra rodada), e o log diz que é configuração, não instabilidade
    logger.error("[cobranca-cliente] sessão da Stripe não obtida", {
      pagamento: l.id,
      erro: erro.message,
      tipo: erro.type,
      configuracao: credencialRecusada(erro),
    });
    const validacao =
      erro.statusCode === 400 &&
      erro.type !== "StripeIdempotencyError" &&
      erro.type !== "idempotency_error";
    return validacao ? { tipo: "inexistente" } : { tipo: "erro" };
  }
}

/** PaymentIntent da sessão em andamento ou pago (3DS, processando, capturar, pago). */
function piEmAndamento(s: Stripe.Checkout.Session): boolean {
  const pi = s.payment_intent;
  if (pi && typeof pi === "object") {
    return ["processing", "requires_action", "requires_capture", "succeeded"].includes(pi.status);
  }
  return false;
}

/** Pagamento já iniciado nesta sessão (Pix gerado, 3DS, processando ou pago). */
function pagamentoEmVoo(s: Stripe.Checkout.Session): boolean {
  if (s.status === "complete" || s.payment_status !== "unpaid") return true;
  return piEmAndamento(s);
}

/** Estado atual da sessão na Stripe (com o PaymentIntent), ou null se não deu. */
async function consultarSessao(
  stripe: Dependencias["stripe"],
  sessaoId: string,
): Promise<Stripe.Checkout.Session | null> {
  try {
    return await stripe.checkout.sessions.retrieve(sessaoId, { expand: ["payment_intent"] });
  } catch (e) {
    // null = "não sei o estado": todo chamador responde TENTAR_DE_NOVO (nunca abre
    // outra cobrança nem orienta pagar no local). Registra, para chave revogada ou
    // de outra conta não ficar invisível.
    const erro = e as { type?: string; statusCode?: number; message?: string };
    logger.error("[cobranca-cliente] sessão da Stripe não consultada", {
      sessao: sessaoId,
      erro: erro?.message,
      tipo: erro?.type,
      configuracao: credencialRecusada(erro),
    });
    return null;
  }
}

/** A Stripe recusou a chave (revogada, de outra conta, sem permissão). */
function credencialRecusada(e: { type?: string; statusCode?: number } | null | undefined): boolean {
  return (
    e?.type === "StripeAuthenticationError" ||
    e?.type === "StripePermissionError" ||
    e?.statusCode === 401 ||
    e?.statusCode === 403
  );
}

/**
 * Garante que a sessão não é mais pagável, sem nunca encerrar uma com pagamento
 * em andamento. Tolera a que já expirou antes (falha parcial de uma chamada
 * anterior: expirou na Stripe mas não cancelou aqui).
 */
async function encerrarSessao(
  stripe: Dependencias["stripe"],
  sessaoId: string,
): Promise<"encerrada" | "em_voo" | "erro"> {
  const consultar = () => consultarSessao(stripe, sessaoId);
  const antes = await consultar();
  if (!antes) return "erro";
  if (antes.status === "expired") return "encerrada";
  if (pagamentoEmVoo(antes)) return "em_voo";
  try {
    await stripe.checkout.sessions.expire(sessaoId);
    return "encerrada";
  } catch (e) {
    const depois = await consultar();
    if (depois?.status === "expired") return "encerrada";
    logger.error("[cobranca-cliente] sessão antiga não expirou", {
      sessao: sessaoId,
      erro: (e as Error).message,
    });
    return depois && pagamentoEmVoo(depois) ? "em_voo" : "erro";
  }
}

/** Grava a sessão na rodada; true só se a rodada ainda era PENDING (1 linha). */
async function gravarSessao(
  pagamentoId: string,
  sessao: Stripe.Checkout.Session,
  agora: number,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .update({
      provider_checkout_session_id: sessao.id,
      provider_checkout_url: sessao.url,
      updated_at: new Date(agora).toISOString(),
    })
    .eq("id", pagamentoId)
    .eq("status", "PENDING")
    .select("id");
  if (error || (data ?? []).length !== 1) {
    // a próxima chamada recupera a mesma sessão pela chave
    logger.error("[cobranca-cliente] sessão criada mas não gravada", { pagamento: pagamentoId });
    return false;
  }
  return true;
}

/** Cancela a rodada; true só se ela ainda era PENDING (1 linha afetada). */
async function cancelarRodada(id: string, agora: number): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("customer_payments")
    .update({ status: "CANCELLED", updated_at: new Date(agora).toISOString() })
    .eq("id", id)
    .eq("status", "PENDING")
    .select("id");
  return !error && (data ?? []).length === 1;
}

/**
 * Reserva o horário (B11.3) até a sessão poder ser paga, mais a folga do relógio.
 * Só em agendamento 'pending'; confirmado não precisa de reserva. true = gravado
 * (ou agendamento já confirmado).
 */
async function reservarHorario(agendamentoId: string, validadeMs: number, agora: number) {
  const ate = Number.isNaN(validadeMs) ? agora + RESERVA_MINIMA_DO_HORARIO_MS : validadeMs;
  const alvo = new Date(ate + FOLGA_RELOGIO_MS).toISOString();
  // a reserva só aumenta: nunca encurta uma reserva mais longa já gravada
  const { data, error } = await supabaseAdmin
    .from("appointments")
    .update({ payment_hold_until: alvo })
    .eq("id", agendamentoId)
    .eq("status", "pending")
    .or(`payment_hold_until.is.null,payment_hold_until.lt."${alvo}"`)
    .select("id");
  if (error) return false;
  if ((data ?? []).length === 1) return true;
  // nenhuma linha: segue se já há reserva igual ou mais longa, ou se o agendamento
  // está confirmado (sem reserva a fazer); cancelado ou trocado = não abre sessão
  const { data: atual, error: e } = await supabaseAdmin
    .from("appointments")
    .select("status, payment_hold_until")
    .eq("id", agendamentoId)
    .maybeSingle();
  if (e || !atual) return false;
  if (atual.status === "confirmed") return true;
  return (
    atual.status === "pending" &&
    !!atual.payment_hold_until &&
    Date.parse(atual.payment_hold_until) >= Date.parse(alvo)
  );
}

/** Colunas que as rotinas leem de uma rodada. */
export const COLUNAS_DA_RODADA =
  "id, status, provider, idempotency_key, provider_checkout_url, provider_checkout_session_id, amount_cents, platform_fee_cents, stripe_destination_account, stripe_checkout_params, created_at";

export type RodadaDeCobranca = Rodada;

/**
 * Encerra uma rodada PENDING da Stripe (varredura da B11.3): recupera a sessão
 * pela chave se o id não foi gravado, expira se aberta, e só então cancela a
 * linha. "em_voo" = pagamento iniciado ou feito: não mexer (o webhook resolve).
 */
export async function encerrarRodadaAberta(
  stripe: Dependencias["stripe"],
  shopId: string,
  l: Rodada,
  agora: number,
): Promise<"encerrada" | "em_voo" | "erro"> {
  let sessaoId = l.provider_checkout_session_id;
  const validade = validadeDaRodada(l);
  const morta = !Number.isNaN(validade) && validade + FOLGA_RELOGIO_MS <= agora;
  if (!sessaoId && morta && l.stripe_checkout_params) {
    // sem id e com a validade congelada vencida: qualquer sessão desta rodada já
    // expirou na Stripe; não se cria nada só para expirar. Se ela foi paga, o
    // webhook acha a linha pelo client_reference_id e grava PAID com alerta.
    return (await cancelarRodada(l.id, agora)) ? "encerrada" : "erro";
  }
  if (!sessaoId) {
    if (!l.stripe_checkout_params) return "erro";
    const r = await sessaoDaRodada(stripe, shopId, l, agora);
    if (r.tipo === "sessao") sessaoId = r.sessao.id;
    else if (r.tipo === "erro") return "erro";
  }
  if (sessaoId) {
    const atual = await consultarSessao(stripe, sessaoId);
    if (!atual) return "erro";
    if (atual.status === "complete") {
      if (atual.payment_status !== "unpaid" || piEmAndamento(atual)) return "em_voo";
    } else if (atual.status === "open") {
      const fim = await encerrarSessao(stripe, sessaoId);
      if (fim !== "encerrada") return fim;
    }
  }
  return (await cancelarRodada(l.id, agora)) ? "encerrada" : "erro";
}

/** Próximo número de rodada: maior já usado + 1 (não depende de quantas linhas restam). */
function proximaRodada(agendamentoId: string, linhas: Rodada[]): number {
  const prefixo = `agendamento:${agendamentoId}:`;
  let maior = 0;
  for (const l of linhas) {
    if (!l.idempotency_key?.startsWith(prefixo)) continue;
    const n = Number(l.idempotency_key.slice(prefixo.length).split(":")[0]);
    if (Number.isInteger(n) && n > maior) maior = n;
  }
  return Math.max(maior, linhas.length) + 1;
}

/**
 * Abre (ou devolve) o pagamento online de um agendamento. Idempotente por
 * agendamento: a rodada viva com os valores de agora é reaproveitada; as demais
 * são encerradas antes de abrir a próxima.
 */
export async function cobrancaDoAgendamento(
  appointmentId: string,
  solicitante: Solicitante,
  deps: Dependencias,
): Promise<ResultadoCobranca> {
  if (!solicitante?.lojaId || !solicitante?.clienteId) {
    return { tipo: "indisponivel", motivo: "agendamento_inexistente" };
  }
  if (stripeDeProducaoBloqueada()) {
    logger.error("[cobranca-cliente] chave de produção da Stripe fora de produção");
    return { tipo: "indisponivel", motivo: "stripe_producao_bloqueada" };
  }
  const agora = deps.agora ?? Date.now;

  const { data: ag, error: erroAg } = await supabaseAdmin
    .from("appointments")
    .select("id, shop_id, client_id, service_id, status, price")
    .eq("id", appointmentId)
    .maybeSingle();
  if (erroAg) return TENTAR_DE_NOVO;
  // sem revelar se o agendamento existe: de outra loja ou cliente = inexistente
  if (!ag || ag.shop_id !== solicitante.lojaId || ag.client_id !== solicitante.clienteId) {
    return { tipo: "indisponivel", motivo: "agendamento_inexistente" };
  }
  if (ag.status !== "pending" && ag.status !== "confirmed") {
    return { tipo: "indisponivel", motivo: "agendamento_encerrado" };
  }

  const { data: conta, error: erroConta } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .select(
      "stripe_connected_account_id, stripe_status, card_enabled, pix_enabled, policy_type, deposit_type, deposit_value",
    )
    .eq("shop_id", ag.shop_id)
    .maybeSingle();
  if (erroConta) return TENTAR_DE_NOVO;
  if (!conta) return { tipo: "sem_cobranca" };

  const precoCentavos = Math.round(Number(ag.price ?? 0) * 100);
  const valor = valorACobrar(precoCentavos, politicaDaLoja(conta));
  if (valor === 0) return { tipo: "sem_cobranca" };
  const destino = conta.stripe_connected_account_id;
  if (!destino || conta.stripe_status !== "ACTIVE") {
    return { tipo: "indisponivel", motivo: "subconta_inativa" };
  }
  const meios: Array<"card" | "pix"> = [];
  if (conta.card_enabled) meios.push("card");
  if (conta.pix_enabled) meios.push("pix");
  if (meios.length === 0) return { tipo: "indisponivel", motivo: "sem_meio" };
  const taxa = taxaDaPlataforma(valor);
  if (taxa === null) {
    // falha fechada antes de gravar ou abrir sessão
    logger.error("[cobranca-cliente] taxa da plataforma inválida", { valor });
    return { tipo: "indisponivel", motivo: "taxa_invalida" };
  }

  const { data: anteriores, error: erroAnt } = await supabaseAdmin
    .from("customer_payments")
    .select(
      "id, status, provider, idempotency_key, provider_checkout_url, provider_checkout_session_id, amount_cents, platform_fee_cents, stripe_destination_account, stripe_checkout_params, created_at",
    )
    .eq("shop_id", ag.shop_id)
    .eq("appointment_id", ag.id)
    .order("created_at", { ascending: false });
  if (erroAnt) return TENTAR_DE_NOVO;
  const todas = (anteriores ?? []) as Rodada[];
  // rodadas desta cobrança online (as de outro provedor só contam para "já pago")
  const linhas = todas.filter((l) => l.provider === "STRIPE");
  // dinheiro já entrou (mesmo que estornado em parte ou contestado): não cobra de novo
  const PAGO = ["PAID", "PROCESSING", "PARTIALLY_REFUNDED", "CHARGEBACK"];
  if (todas.some((l) => PAGO.includes(l.status))) {
    return { tipo: "ja_pago" };
  }
  // cobrança Pix antiga (Woovi) ainda aberta para este agendamento: não dá para
  // encerrá-la daqui; não abre outra até a conciliação (nunca duas pagáveis)
  if (todas.some((l) => l.provider === "WOOVI" && l.status === "PENDING")) {
    logger.error("[cobranca-cliente] Pix antigo pendente no agendamento", { agendamento: ag.id });
    return TENTAR_DE_NOVO;
  }

  // Rodadas PENDING de validade vencida: o prazo vencido não prova que não houve
  // pagamento (sessão paga no último minuto, webhook atrasado). Só fecha como
  // EXPIRED com a Stripe confirmando; senão não abre outra cobrança.
  for (const l of linhas) {
    if (l.status !== "PENDING") continue;
    const ate = validadeDaRodada(l);
    if (Number.isNaN(ate) || ate + FOLGA_RELOGIO_MS > agora()) continue;
    let sessaoId = l.provider_checkout_session_id;
    if (!sessaoId && !l.stripe_checkout_params) {
      // linha antiga sem sessão nem corpo: nada prova que não houve pagamento.
      // Fica PENDING para conciliação manual; não abre outra cobrança.
      logger.error("[cobranca-cliente] rodada PENDING sem como provar o estado na Stripe", {
        pagamento: l.id,
      });
      return TENTAR_DE_NOVO;
    }
    if (!sessaoId) {
      // resposta perdida: a mesma chave devolve a sessão, se ela chegou a existir
      const r = await sessaoDaRodada(deps.stripe, ag.shop_id, l, agora());
      if (r.tipo === "sessao") sessaoId = r.sessao.id;
      else if (r.tipo === "erro") return TENTAR_DE_NOVO;
    }
    if (sessaoId) {
      const atual = await consultarSessao(deps.stripe, sessaoId);
      if (!atual) return TENTAR_DE_NOVO;
      if (atual.status === "complete") {
        if (atual.payment_status !== "unpaid" || piEmAndamento(atual)) return TENTAR_DE_NOVO;
      } else if (atual.status === "open") {
        if ((await encerrarSessao(deps.stripe, sessaoId)) !== "encerrada") return TENTAR_DE_NOVO;
      }
    }
    const { data, error } = await supabaseAdmin
      .from("customer_payments")
      .update({ status: "EXPIRED", updated_at: new Date(agora()).toISOString() })
      .eq("id", l.id)
      .eq("status", "PENDING")
      .select("id");
    if (error || (data ?? []).length !== 1) return TENTAR_DE_NOVO;
    l.status = "EXPIRED";
  }

  // Rodadas já encerradas aqui (FAILED, CANCELLED, EXPIRED) mas com sessão que
  // pode seguir aberta na Stripe: o estado local não prova que ela morreu.
  for (const l of linhas) {
    if (l.status === "PENDING" || !l.provider_checkout_session_id) continue;
    const ate = validadeDaRodada(l);
    const limite = Number.isNaN(ate) ? Date.parse(l.created_at) + VALIDADE_MAXIMA_STRIPE_MS : ate;
    if (!Number.isNaN(limite) && limite + FOLGA_RELOGIO_MS <= agora()) continue;
    const atual = await consultarSessao(deps.stripe, l.provider_checkout_session_id);
    if (!atual) return TENTAR_DE_NOVO;
    if (atual.status === "expired") continue;
    if (atual.status === "complete") {
      // concluída sem pagamento (Pix vencido ou recusado) não cobra mais nada
      if (atual.payment_status === "unpaid" && !piEmAndamento(atual)) continue;
      return TENTAR_DE_NOVO;
    }
    if ((await encerrarSessao(deps.stripe, l.provider_checkout_session_id)) !== "encerrada") {
      return TENTAR_DE_NOVO;
    }
  }

  // Rodadas PENDING cuja sessão ainda pode estar pagável na Stripe. Validade
  // ilegível conta como viva (é encerrada, nunca ignorada).
  const vivas = linhas.filter((l) => {
    if (l.status !== "PENDING") return false;
    const ate = validadeDaRodada(l);
    return Number.isNaN(ate) || ate + FOLGA_RELOGIO_MS > agora();
  });
  for (const l of vivas) {
    const mesmaRodada =
      l.amount_cents === valor &&
      (l.platform_fee_cents ?? 0) === taxa &&
      l.stripe_destination_account === destino;
    const tempoRestante = validadeDaRodada(l) - agora();
    if (mesmaRodada && tempoRestante > TEMPO_MINIMO_PARA_PAGAR_MS) {
      if (l.provider_checkout_url && l.provider_checkout_session_id) {
        // confirma na Stripe antes de entregar (o webhook pode estar atrasado)
        const atual = await consultarSessao(deps.stripe, l.provider_checkout_session_id);
        if (!atual) return TENTAR_DE_NOVO;
        if (atual.status === "expired") {
          if (!(await cancelarRodada(l.id, agora()))) return TENTAR_DE_NOVO;
          l.status = "CANCELLED";
          continue;
        }
        // concluída ou com pagamento em andamento: o webhook resolve
        if (atual.status !== "open" || pagamentoEmVoo(atual)) return TENTAR_DE_NOVO;
        if (!(await reservarHorario(ag.id, validadeDaRodada(l), agora()))) return TENTAR_DE_NOVO;
        return {
          tipo: "checkout",
          url: l.provider_checkout_url,
          pagamentoId: l.id,
          valorCentavos: valor,
        };
      }
      // resposta perdida: mesmo corpo, mesma chave
      if (!(await reservarHorario(ag.id, validadeDaRodada(l), agora()))) return TENTAR_DE_NOVO;
      const r = await sessaoDaRodada(deps.stripe, ag.shop_id, l, agora());
      if (r.tipo === "sessao" && r.sessao.url) {
        if (!(await gravarSessao(l.id, r.sessao, agora()))) return TENTAR_DE_NOVO;
        return { tipo: "checkout", url: r.sessao.url, pagamentoId: l.id, valorCentavos: valor };
      }
      if (r.tipo !== "inexistente") return TENTAR_DE_NOVO;
      if (!(await cancelarRodada(l.id, agora()))) return TENTAR_DE_NOVO;
      l.status = "CANCELLED";
      continue;
    }
    // rodada de outro valor, taxa ou subconta (ou quase vencida): encerrar
    let sessaoId = l.provider_checkout_session_id;
    if (!sessaoId) {
      const r = await sessaoDaRodada(deps.stripe, ag.shop_id, l, agora());
      if (r.tipo === "sessao") sessaoId = r.sessao.id;
      else if (r.tipo === "erro") return TENTAR_DE_NOVO;
    }
    if (sessaoId) {
      const fim = await encerrarSessao(deps.stripe, sessaoId);
      // pagamento em andamento: o webhook (fatia 2) resolve; não abre outra cobrança
      if (fim !== "encerrada") return TENTAR_DE_NOVO;
    }
    if (!(await cancelarRodada(l.id, agora()))) return TENTAR_DE_NOVO;
    l.status = "CANCELLED";
  }

  // só aqui, antes de abrir cobrança NOVA: a que já estava aberta foi devolvida acima e vai até o fim
  try {
    if (!(await vendaOnlineLiberada(ag.shop_id))) {
      return { tipo: "indisponivel", motivo: "termos_pendentes" };
    }
  } catch (e) {
    logger.error("[cobranca-cliente] venda online não conferida", e, { loja: ag.shop_id });
    return TENTAR_DE_NOVO;
  }

  const { data: servico } = await supabaseAdmin
    .from("services")
    .select("name")
    .eq("id", ag.service_id)
    .eq("shop_id", ag.shop_id)
    .maybeSingle();
  const nomeServico = servico?.name ?? "Serviço";
  const { data: loja, error: erroLoja } = await supabaseAdmin
    .from("shops")
    .select("name")
    .eq("id", ag.shop_id)
    .maybeSingle();
  // sem o nome, a página mostra "Brizu" (nunca a marca da conta da plataforma)
  if (erroLoja) logger.warn("[cobranca-cliente] nome da loja não lido", { loja: ag.shop_id });

  // nova rodada: corpo da sessão congelado na linha ANTES da Stripe
  const pagamentoId = randomUUID();
  const chave = `agendamento:${ag.id}:${proximaRodada(ag.id, todas)}`;
  const site = enderecoDoSite();
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: "payment",
    payment_method_types: meios,
    line_items: [
      {
        quantity: 1,
        price_data: { currency: "brl", unit_amount: valor, product_data: { name: nomeServico } },
      },
    ],
    payment_intent_data: {
      on_behalf_of: destino,
      transfer_data: { destination: destino },
      ...(taxa > 0 ? { application_fee_amount: taxa } : {}),
      metadata: { brizu_pagamento: pagamentoId, brizu_agendamento: ag.id },
    },
    metadata: { brizu_pagamento: pagamentoId, brizu_agendamento: ag.id },
    client_reference_id: pagamentoId,
    // o QR do Pix vence no prazo para pagar (o padrão da Stripe é 1 dia, o que
    // prenderia o horário): a reserva nunca fica além da sessão
    ...(meios.includes("pix")
      ? {
          payment_method_options: {
            pix: { expires_after_seconds: Math.round(PRAZO_PARA_PAGAR_MS / 1000) },
          },
        }
      : {}),
    // marca SÓ desta sessão: a conta da plataforma na Stripe atende outros sites,
    // então o nome e o ícone dela não podem ser trocados no painel
    branding_settings: marcaDoCheckout(site, loja?.name ?? null),
    expires_at: Math.floor((agora() + VALIDADE_DA_SESSAO_MS) / 1000),
    success_url: `${site}/agendamento/pagamento?status=ok&p=${pagamentoId}`,
    cancel_url: `${site}/agendamento/pagamento?status=cancelado&p=${pagamentoId}`,
  };
  const { data: criado, error: erroCriar } = await supabaseAdmin
    .from("customer_payments")
    .insert({
      id: pagamentoId,
      shop_id: ag.shop_id,
      appointment_id: ag.id,
      client_id: ag.client_id,
      service_name: nomeServico,
      amount_cents: valor,
      deposit_amount_cents: valor < precoCentavos ? valor : null,
      method: meios[0] === "card" ? "CARD" : "PIX", // palpite; o meio real vem do webhook
      status: "PENDING",
      provider: "STRIPE",
      platform_fee_cents: taxa,
      stripe_destination_account: destino,
      stripe_checkout_params: params as unknown as Json,
      idempotency_key: chave,
    })
    .select("id")
    .single();
  // chave já usada por outra chamada simultânea: uma linha só; o cliente tenta de novo
  if (erroCriar || !criado) return TENTAR_DE_NOVO;

  // Revalida o agendamento logo antes da Stripe: cancelado ou com preço mudado
  // entre a leitura e aqui = não cria sessão. (Cancelamento DEPOIS da sessão é da
  // fatia 3: cancelar expira as rodadas abertas; pago em cancelado é estornado.)
  const { data: agAgora, error: erroAgAgora } = await supabaseAdmin
    .from("appointments")
    .select("status, price")
    .eq("id", ag.id)
    .eq("shop_id", ag.shop_id)
    .maybeSingle();
  if (
    erroAgAgora ||
    !agAgora ||
    (agAgora.status !== "pending" && agAgora.status !== "confirmed") ||
    Math.round(Number(agAgora.price ?? 0) * 100) !== precoCentavos
  ) {
    await cancelarRodada(pagamentoId, agora());
    return TENTAR_DE_NOVO;
  }
  // ...e a conta da loja: subconta, status, meios, política e taxa de agora têm de
  // dar exatamente o corpo congelado; senão não cria sessão
  const { data: contaAgora, error: erroContaAgora } = await supabaseAdmin
    .from("tenant_payment_accounts")
    .select(
      "stripe_connected_account_id, stripe_status, card_enabled, pix_enabled, policy_type, deposit_type, deposit_value",
    )
    .eq("shop_id", ag.shop_id)
    .maybeSingle();
  const meiosAgora: string[] = [];
  if (contaAgora?.card_enabled) meiosAgora.push("card");
  if (contaAgora?.pix_enabled) meiosAgora.push("pix");
  const valorAgora = contaAgora ? valorACobrar(precoCentavos, politicaDaLoja(contaAgora)) : 0;
  if (
    erroContaAgora ||
    !contaAgora ||
    contaAgora.stripe_status !== "ACTIVE" ||
    contaAgora.stripe_connected_account_id !== destino ||
    meiosAgora.join(",") !== meios.join(",") ||
    valorAgora !== valor ||
    taxaDaPlataforma(valorAgora) !== taxa
  ) {
    await cancelarRodada(pagamentoId, agora());
    return TENTAR_DE_NOVO;
  }

  const rodada: Rodada = {
    id: pagamentoId,
    status: "PENDING",
    idempotency_key: chave,
    provider: "STRIPE",
    provider_checkout_url: null,
    provider_checkout_session_id: null,
    amount_cents: valor,
    platform_fee_cents: taxa,
    stripe_destination_account: destino,
    stripe_checkout_params: params,
    created_at: new Date(agora()).toISOString(),
  };
  // reserva o horário ANTES da Stripe: uma sessão nunca existe sem reserva
  if (!(await reservarHorario(ag.id, validadeDaRodada(rodada), agora()))) {
    await cancelarRodada(pagamentoId, agora());
    return TENTAR_DE_NOVO;
  }
  const r = await sessaoDaRodada(deps.stripe, ag.shop_id, rodada, agora());
  // falha ou resposta perdida: a linha fica PENDING sem URL e a próxima chamada
  // repete o mesmo corpo com a mesma chave
  if (r.tipo !== "sessao" || !r.sessao.url) return TENTAR_DE_NOVO;
  if (!(await gravarSessao(pagamentoId, r.sessao, agora()))) return TENTAR_DE_NOVO;
  return { tipo: "checkout", url: r.sessao.url, pagamentoId, valorCentavos: valor };
}
