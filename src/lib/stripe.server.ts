import { timingSafeEqual } from "node:crypto";
import Stripe from "stripe";
import { origemDoSite } from "@/lib/origem-do-site";

const getEnv = (key: string): string => {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not configured`);
  return value;
};

export type StripeEnv = "sandbox" | "live";

/** Versão da API da Stripe usada por todo cliente do Brizu (um lugar só). */
export const STRIPE_API_VERSION = "2026-03-25.dahlia" as const;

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
export function ambienteStripe(fonte: FonteEnv = process.env): StripeEnv {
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
      | "STRIPE_KEY_CONFLICT",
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
export function chaveDaStripe(env: StripeEnv, fonte: FonteEnv = process.env): string {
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
 * API, SEMPRE direto com api.stripe.com (checkout, webhook, billing, Connect,
 * cobrança do cliente final, estorno, varredura).
 *
 * Decisão (2026-11-30): o Brizu não usa mais o gateway Stripe da Lovable. Ele era
 * ligado pela mera presença de LOVABLE_API_KEY — que é a chave da IA (Sofia,
 * ai-router, voz) — e então mandava a chave secreta da Stripe a um terceiro, com
 * uma chave de conexão cujo ambiente e conta não dá para verificar.
 */
export function createStripeClient(env: StripeEnv): Stripe {
  return new Stripe(chaveDaStripe(env), { apiVersion: STRIPE_API_VERSION });
}

export function getStripeErrorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const e = error as { message?: string; raw?: { message?: string } };
    return e.raw?.message ?? e.message ?? "Stripe request failed";
  }
  return "Stripe request failed";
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

  let timestamp: string | undefined;
  const v1Signatures: string[] = [];
  for (const part of signature.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t") timestamp = value;
    if (key === "v1") v1Signatures.push(value);
  }
  if (!timestamp || v1Signatures.length === 0) throw new Error("Invalid signature format");

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (age > 300) throw new Error("Webhook timestamp too old");

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  const expected = Buffer.from(new Uint8Array(signed)).toString("hex");

  // Stripe may send several v1 signatures during a secret rotation. Compare each
  // in constant time: Array.includes short-circuits on the first differing byte,
  // which leaks the expected digest through response timing.
  const expectedBuf = Buffer.from(expected, "hex");
  const matches = v1Signatures.some((candidate) => {
    const candidateBuf = Buffer.from(candidate, "hex");
    if (candidateBuf.length !== expectedBuf.length || candidateBuf.length === 0) return false;
    return timingSafeEqual(candidateBuf, expectedBuf);
  });
  if (!matches) throw new Error("Invalid webhook signature");
  return JSON.parse(body);
}
