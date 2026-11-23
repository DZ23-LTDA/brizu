/**
 * Verificação de assinatura de webhooks (server-only).
 *
 * Padrão único para provedores que assinam o corpo cru com HMAC-SHA256
 * (Meta/WhatsApp Cloud API via `X-Hub-Signature-256`, Evolution, etc.).
 *
 * REGRAS:
 *  - sempre comparar em tempo constante;
 *  - sempre validar sobre o corpo CRU (nunca sobre o JSON reserializado);
 *  - ausência de segredo configurado é FAIL-CLOSED (rejeita), nunca "passa".
 */

/** Comparação de strings em tempo constante (evita oráculo de temporização). */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** HMAC-SHA256 do corpo cru, comparado com o header `sha256=<hex>`. */
export async function verifyHmacSha256(
  raw: string,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const provided = signatureHeader
    .replace(/^sha256=/i, "")
    .trim()
    .toLowerCase();
  if (!provided) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(raw));
  const expected = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return timingSafeEqualStr(provided, expected);
}

/**
 * Assinatura da Meta (WhatsApp Cloud API / Messenger).
 * Header: `X-Hub-Signature-256: sha256=<hex>`; segredo: App Secret do app Meta.
 */
export async function verifyMetaSignature(
  request: Request,
  raw: string,
): Promise<
  { ok: true } | { ok: false; reason: "missing_secret" | "missing_signature" | "invalid_signature" }
> {
  const secret = process.env.META_APP_SECRET;
  if (!secret) return { ok: false, reason: "missing_secret" };

  const header =
    request.headers.get("x-hub-signature-256") ?? request.headers.get("X-Hub-Signature-256");
  if (!header) return { ok: false, reason: "missing_signature" };

  return (await verifyHmacSha256(raw, header, secret))
    ? { ok: true }
    : { ok: false, reason: "invalid_signature" };
}
