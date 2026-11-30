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

/**
 * Ambiente da Stripe: `STRIPE_ENV` quando definido; senão "live" se houver chave
 * de produção, "sandbox" caso contrário. Lido por chamada (no Worker o ambiente
 * é injetado por requisição). Antes a regra estava copiada em cada checkout.
 */
export function ambienteStripe(): StripeEnv {
  return (
    (process.env["STRIPE_ENV"] as StripeEnv | undefined) ??
    (process.env["STRIPE_LIVE_API_KEY"] ? "live" : "sandbox")
  );
}

/** Origem usada nas URLs de retorno do checkout (sucesso, cancelamento). */
export function origemDoCheckout(): string {
  return origemDoSite();
}

const GATEWAY_STRIPE_BASE = "https://connector-gateway.lovable.dev/stripe";

export function getConnectionApiKey(env: StripeEnv): string {
  return env === "sandbox" ? getEnv("STRIPE_SANDBOX_API_KEY") : getEnv("STRIPE_LIVE_API_KEY");
}

export function createStripeClient(env: StripeEnv): Stripe {
  const connectionApiKey = getConnectionApiKey(env);
  // Deploy self-hospedado (fora da Lovable): sem LOVABLE_API_KEY, fala DIRETO com
  // a Stripe usando a chave secreta da conta. Com a chave presente, mantem o
  // gateway da Lovable (compat com o ambiente original). Mesma correcao nos dois apps.
  const lovableApiKey = process.env["LOVABLE_API_KEY"];
  if (!lovableApiKey) {
    return new Stripe(connectionApiKey, { apiVersion: STRIPE_API_VERSION });
  }

  return new Stripe(connectionApiKey, {
    apiVersion: STRIPE_API_VERSION,
    httpClient: Stripe.createFetchHttpClient((input, init) => {
      const stripeUrl = input instanceof Request ? input.url : input.toString();
      const gatewayUrl = stripeUrl.replace("https://api.stripe.com", GATEWAY_STRIPE_BASE);
      return fetch(gatewayUrl, {
        ...init,
        headers: {
          ...Object.fromEntries(
            new Headers(
              init?.headers ?? (input instanceof Request ? input.headers : undefined),
            ).entries(),
          ),
          "X-Connection-Api-Key": connectionApiKey,
          "Lovable-API-Key": lovableApiKey,
        },
      });
    }),
  });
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
