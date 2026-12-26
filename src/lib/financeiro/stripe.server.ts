import Stripe from "stripe";
import {
  ambienteDoProcesso,
  conferirStripeSimulada,
  lerAmbiente,
  type DestinoDaStripe,
} from "@/lib/config/ambiente.server";
import { origemDoSite } from "@/lib/config/publico";
import { semDadoPessoal } from "@/lib/infra/erro-para-o-navegador";
import { logger } from "@/lib/infra/logger";
import { conferirAssinaturaStripe } from "@/lib/seguranca/assinatura.server";

/** Segredo do webhook BYTE A BYTE (sem aparar); vazio ou só espaços = não configurado. */
const getEnv = (
  key: "PAYMENTS_SANDBOX_WEBHOOK_SECRET" | "PAYMENTS_LIVE_WEBHOOK_SECRET",
): string => {
  const value = lerAmbiente(key);
  if (!value) throw new Error(`${key} is not configured`);
  return value;
};

export type StripeEnv = "sandbox" | "live";

/** Versão da API da Stripe usada por todo cliente do Brizu (um lugar só). */
const STRIPE_API_VERSION = "2026-03-25.dahlia" as const;

type FonteEnv = Record<string, string | undefined>;
const ler = (fonte: FonteEnv, nome: string) => fonte[nome]?.trim() || "";
const ehLive = (chave: string) => /^(sk|rk)_live_/.test(chave);
const ehTeste = (chave: string) => /^(sk|rk)_test_/.test(chave);

/**
 * Ambiente da Stripe. `STRIPE_ENV` ("live" ou "sandbox", sem diferenciar
 * maiúsculas nem espaços) manda; preenchido e inválido ("prod") FALHA FECHADO.
 * Sem STRIPE_ENV, deduz pelas chaves secretas (sk_/rk_ live ou test) nas três
 * variáveis: se há dos DOIS ambientes, é ambíguo e FALHA FECHADO (nunca promove
 * para produção sozinho); se há só de um, é esse; sem nenhuma, sandbox (o padrão
 * que não cobra de verdade). Lido por chamada.
 */
export function ambienteStripe(fonte: FonteEnv = ambienteDoProcesso()): StripeEnv {
  const declarado = ler(fonte, "STRIPE_ENV").toLowerCase();
  if (declarado === "live" || declarado === "sandbox") return declarado;
  if (declarado) {
    throw new ErroConfigStripe(
      "STRIPE_ENV_INVALID",
      `STRIPE_ENV inválido ("${declarado}"): use "live" ou "sandbox"`,
    );
  }
  const chaves = ["STRIPE_LIVE_API_KEY", "STRIPE_SANDBOX_API_KEY", "STRIPE_SECRET_KEY"].map((n) =>
    ler(fonte, n),
  );
  const temLive = chaves.some(ehLive);
  const temTeste = chaves.some(ehTeste);
  if (temLive && temTeste) {
    throw new ErroConfigStripe(
      "STRIPE_ENV_INVALID",
      "há chaves da Stripe de produção e de teste e STRIPE_ENV não está definido: defina STRIPE_ENV",
    );
  }
  return temLive ? "live" : "sandbox";
}

/**
 * Configuração da Stripe com problema: código estável. SÓ `STRIPE_NOT_CONFIGURED`
 * (nenhuma chave) é ausência; os demais são configuração ERRADA e nunca podem virar
 * "indisponível" (que libera outro meio de cobrança).
 */
export class ErroConfigStripe extends Error {
  constructor(
    readonly code:
      | "STRIPE_NOT_CONFIGURED"
      | "STRIPE_ENV_INVALID"
      | "STRIPE_KEY_INVALID"
      | "STRIPE_KEY_ENV_MISMATCH"
      | "STRIPE_KEY_CONFLICT"
      | "STRIPE_SIMULADA_RECUSADA",
    message: string,
  ) {
    super(message);
    this.name = "ErroConfigStripe";
  }
}

/** Origem usada nas URLs de retorno do checkout (sucesso, cancelamento). */
export function origemDoCheckout(): string {
  return origemDoSite();
}

/**
 * Chave secreta da Stripe para o ambiente — UMA regra para todo cliente (checkout,
 * webhook, Connect, cobrança do cliente final, estorno). Antes havia duas: o
 * checkout/webhook lia só STRIPE_LIVE/SANDBOX_API_KEY e o Connect/cobrança lia
 * STRIPE_SECRET_KEY primeiro — com só STRIPE_SECRET_KEY o Checkout abria e todo
 * webhook voltava 400 (docs/deploy/cobranca-cliente-final.md, teste de 2026-11-28).
 *
 * Ordem: a chave do ambiente (STRIPE_LIVE_API_KEY / STRIPE_SANDBOX_API_KEY) e, se
 * vazia, STRIPE_SECRET_KEY (no deploy é a mesma chave da plataforma).
 * - Só chave SECRETA DE VERDADE (sk_/rk_ live ou test): qualquer outro valor numa
 *   das variáveis é configuração errada e falha fechado (não cai calado na outra).
 * - As DUAS preenchidas e DIFERENTES: falha fechado (STRIPE_KEY_CONFLICT) — seriam
 *   duas contas, e o Connect/estorno poderia operar numa e o webhook em outra.
 * - Recusa chave de outro ambiente: sk_/rk_live em sandbox, sk_/rk_test em live.
 */
export function chaveDaStripe(env: StripeEnv, fonte: FonteEnv = ambienteDoProcesso()): string {
  const nomeDoAmbiente = env === "sandbox" ? "STRIPE_SANDBOX_API_KEY" : "STRIPE_LIVE_API_KEY";
  const doAmbiente = ler(fonte, nomeDoAmbiente);
  const secreta = ler(fonte, "STRIPE_SECRET_KEY");
  const nomeDoOutro = env === "sandbox" ? "STRIPE_LIVE_API_KEY" : "STRIPE_SANDBOX_API_KEY";
  const doOutro = ler(fonte, nomeDoOutro);
  const real = (c: string) => ehLive(c) || ehTeste(c);
  // TODA variável de chave preenchida precisa ser chave secreta de verdade,
  // inclusive a do outro ambiente (lixo nela é configuração errada, não ignorada)
  for (const [nome, valor] of [
    [nomeDoAmbiente, doAmbiente],
    ["STRIPE_SECRET_KEY", secreta],
    [nomeDoOutro, doOutro],
  ] as const) {
    if (valor && !real(valor)) {
      throw new ErroConfigStripe(
        "STRIPE_KEY_INVALID",
        `${nome} não é uma chave secreta da Stripe (sk_/rk_)`,
      );
    }
  }
  if (doAmbiente && secreta && doAmbiente !== secreta) {
    throw new ErroConfigStripe(
      "STRIPE_KEY_CONFLICT",
      `${nomeDoAmbiente} e STRIPE_SECRET_KEY são chaves diferentes: use a mesma chave da plataforma ou deixe uma vazia`,
    );
  }
  const chave = doAmbiente || secreta;
  if (!chave) {
    // chave só na variável do OUTRO ambiente (ex.: STRIPE_ENV=sandbox com a chave
    // em STRIPE_LIVE_API_KEY) é configuração trocada, não ausência: nunca pode
    // virar "indisponível"
    if (doOutro) {
      throw new ErroConfigStripe(
        "STRIPE_KEY_ENV_MISMATCH",
        `stripe_key_env_mismatch: só há chave em ${nomeDoOutro} para STRIPE_ENV=${env}`,
      );
    }
    throw new ErroConfigStripe("STRIPE_NOT_CONFIGURED", `${nomeDoAmbiente} is not configured`);
  }
  const live = ehLive(chave);
  const teste = ehTeste(chave);
  if ((env === "sandbox" && live) || (env === "live" && teste)) {
    throw new ErroConfigStripe(
      "STRIPE_KEY_ENV_MISMATCH",
      `stripe_key_env_mismatch: chave de outro ambiente para STRIPE_ENV=${env}`,
    );
  }
  return chave;
}

/**
 * Cliente da Stripe — fábrica única: mesma chave, mesmo ambiente, mesma versão da
 * API, direto com api.stripe.com (checkout, webhook, billing, Connect, cobrança do
 * cliente final, estorno, varredura). A única exceção é o e2e com a Stripe
 * simulada local (STRIPE_API_SIMULADA_URL), recusada fora das seis condições.
 *
 * Decisão (2026-11-30): o Brizu não usa mais o gateway Stripe da Lovable. Ele era
 * ligado pela mera presença de LOVABLE_API_KEY — que é a chave da IA (Sofia,
 * ai-router, voz) — e então mandava a chave secreta da Stripe a um terceiro, com
 * uma chave de conexão cujo ambiente e conta não dá para verificar.
 */
export function createStripeClient(env: StripeEnv): Stripe {
  const destino = destinoDaStripe(env);
  const chave = chaveDaStripe(env);
  if (!destino.simulada) return new Stripe(chave, { apiVersion: STRIPE_API_VERSION });
  // só no e2e: a Stripe SIMULADA local (STRIPE_API_SIMULADA_URL, seis condições
  // conferidas em conferirStripeSimulada); sem novas tentativas nem telemetria
  return new Stripe(chave, {
    apiVersion: STRIPE_API_VERSION,
    host: destino.host,
    port: destino.port,
    protocol: destino.protocol,
    maxNetworkRetries: 0,
    telemetry: false,
  });
}

/**
 * Para onde o cliente fala, conferido a CADA criação (em dev e nos testes a
 * partida do servidor não roda): a válvula da Stripe simulada presente sem as
 * seis condições, ou com um ambiente que não seja sandbox, é recusada.
 */
function destinoDaStripe(env: StripeEnv): DestinoDaStripe {
  let destino: DestinoDaStripe;
  try {
    destino = conferirStripeSimulada(ambienteDoProcesso());
  } catch (e) {
    throw new ErroConfigStripe(
      "STRIPE_SIMULADA_RECUSADA",
      e instanceof Error ? e.message : "Stripe simulada recusada",
    );
  }
  if (destino.simulada && env !== "sandbox") {
    throw new ErroConfigStripe(
      "STRIPE_SIMULADA_RECUSADA",
      "a Stripe simulada do e2e só vale no ambiente sandbox",
    );
  }
  return destino;
}

/** Motivo conhecido da Stripe (`decline_code` ou `code`) na frase que a equipe lê. */
const FRASE_DO_MOTIVO: Record<string, string> = {
  card_declined: "O banco recusou o cartão. O cliente pode falar com o banco ou usar outro cartão.",
  insufficient_funds: "O cartão está sem saldo ou sem limite.",
  expired_card: "O cartão está vencido. Peça outro cartão ao cliente.",
  authentication_required: "O banco pede que o próprio cliente confirme a compra.",
  payment_intent_authentication_failure:
    "O banco não confirmou que era o cliente. Ele pode tentar de novo ou usar outro cartão.",
  incorrect_cvc: "O código de segurança do cartão está errado.",
  incorrect_number: "O número do cartão está errado.",
  processing_error: "O banco não conseguiu processar o cartão agora. Tente de novo mais tarde.",
};
const MESMO_MOTIVO: Record<string, string> = {
  invalid_cvc: "incorrect_cvc",
  invalid_number: "incorrect_number",
};
/** Falha de rede, da Stripe ou de excesso de pedidos: a mesma tentativa pode dar certo daqui a pouco. */
const PASSAGEIRO = new Set(["StripeConnectionError", "StripeAPIError", "StripeRateLimitError"]);

/**
 * O que a equipe lê quando a Stripe recusa: frase nossa pelo motivo, nunca o texto dela, que vem em inglês e pode
 * trazer dado do cadastro. O original fica no log, com máscara.
 */
export function getStripeErrorMessage(error: unknown): string {
  const e = (error && typeof error === "object" ? error : {}) as {
    type?: string;
    message?: unknown;
    code?: string;
    decline_code?: string;
    raw?: { message?: unknown; code?: string; decline_code?: string };
  };
  const motivos = [e.decline_code, e.raw?.decline_code, e.code, e.raw?.code].filter(
    (m): m is string => typeof m === "string",
  );
  const conhecido = motivos
    .map((m) => (Object.hasOwn(MESMO_MOTIVO, m) ? MESMO_MOTIVO[m]! : m))
    .find((m) => Object.hasOwn(FRASE_DO_MOTIVO, m));
  const registro = {
    tipo: e.type,
    motivos: motivos.map(semDadoPessoal),
    mensagem: semDadoPessoal(String(e.raw?.message ?? e.message ?? "")),
  };
  if (conhecido) {
    logger.warn("[stripe] recusa conhecida", registro);
    return FRASE_DO_MOTIVO[conhecido]!;
  }
  logger.error("[stripe] erro trocado pela frase da equipe", registro);
  return PASSAGEIRO.has(e.type ?? "")
    ? "A Stripe não respondeu agora. Tente de novo em instantes."
    : "A Stripe não aceitou o pedido. Avise o suporte.";
}

export const STRIPE_WEBHOOK_MAX_BYTES = 512 * 1024;

async function readWebhookBody(req: Request): Promise<string> {
  const declaredLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > STRIPE_WEBHOOK_MAX_BYTES) {
    throw new Error("Webhook body too large");
  }
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > STRIPE_WEBHOOK_MAX_BYTES) {
      await reader.cancel();
      throw new Error("Webhook body too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export async function verifyWebhook(req: Request, env: StripeEnv): Promise<Stripe.Event> {
  const signature = req.headers.get("stripe-signature");
  if (!signature) throw new Error("Missing signature or body");
  const body = await readWebhookBody(req);
  const secret =
    env === "sandbox"
      ? getEnv("PAYMENTS_SANDBOX_WEBHOOK_SECRET")
      : getEnv("PAYMENTS_LIVE_WEBHOOK_SECRET");

  if (!body) throw new Error("Missing signature or body");

  // Verificação única da assinatura da Stripe (a mesma do webhook do Connect):
  // todas as v1 (troca de segredo), t numérico e na janela, tempo constante.
  const resultado = conferirAssinaturaStripe(body, signature, secret);
  if (resultado === "formato") throw new Error("Invalid signature format");
  if (resultado === "expirada") throw new Error("Webhook timestamp too old");
  if (resultado === "invalida") throw new Error("Invalid webhook signature");
  return JSON.parse(body);
}
