/**
 * Segredos server-side (missão Quest §4/§10): leitura de valores do Supabase
 * Vault e criptografia de envelope AES-256-GCM para credenciais por
 * tenant/profissional.
 *
 * - A chave mestra vive no Vault (`QUEST_TOKEN_ENCRYPTION_KEY`), nunca em
 *   código, nunca exposta ao browser.
 * - Valores criptografados usam envelope versionado
 *   `enc1:<iv_b64>:<authTag_b64>:<ciphertext_b64>` — determinístico o bastante
 *   para rotação futura, nunca contém segredo em claro.
 * - `last4` de credencial é calculado AQUI (backend), jamais no browser.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const vaultCache = new Map<string, string>();

/** Lê um secret do Vault (cacheado em memória do processo). */
export async function getVaultSecret(name: string): Promise<string | null> {
  if (vaultCache.has(name)) return vaultCache.get(name) ?? null;
  // O schema `vault` não é exposto pelo PostgREST. A RPC SECURITY DEFINER é
  // restrita a service_role no banco e devolve somente o segredo solicitado
  // ao backend. Tentar usar `.from("vault.decrypted_secrets")` consulta uma
  // relação literal inexistente no schema público e sempre retornava null.
  const { data, error } = await (
    supabaseAdmin.rpc as unknown as (
      fn: "get_vault_secret",
      args: { p_name: string },
    ) => Promise<{
      data: unknown;
      error: { code?: string; message?: string } | null;
    }>
  ).call(supabaseAdmin, "get_vault_secret", { p_name: name });
  if (error) {
    throw new Error(`vault_secret_read_failed:${error.code ?? "unknown"}`);
  }
  const value = typeof data === "string" && data.length > 0 ? data : null;
  if (value !== null) vaultCache.set(name, value);
  return value;
}

/** Invalida o cache (usado após rotação de chave). */
export function clearVaultCache(): void {
  vaultCache.clear();
}

async function getMasterKey(): Promise<Buffer> {
  const raw = await getVaultSecret("QUEST_TOKEN_ENCRYPTION_KEY");
  if (!raw) throw new Error("quest_token_encryption_key_not_configured");
  // Aceita 64 chars hex (32 bytes) ou deriva 32 bytes via SHA-256 de passphrase.
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  return createHash("sha256").update(raw, "utf8").digest();
}

/** Criptografa um segredo (AES-256-GCM). Retorna envelope versionado. */
export async function encryptSecret(plaintext: string): Promise<string> {
  if (!plaintext) throw new Error("cannot_encrypt_empty");
  const key = await getMasterKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

/** Descriptografa um envelope. Retorna null se inválido (nunca lança o segredo). */
export async function decryptSecret(envelope: string | null | undefined): Promise<string | null> {
  if (!envelope || !envelope.startsWith("enc1:")) return null;
  const parts = envelope.split(":");
  if (parts.length !== 4) return null;
  try {
    const key = await getMasterKey();
    const iv = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const ciphertext = Buffer.from(parts[3], "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Metadata pública segura de credencial: { configured, last4, updatedAt }. */
export function credentialMetadata(
  secret: string | null | undefined,
  updatedAt: string | null | undefined,
): { configured: boolean; last4: string | null; updatedAt: string | null } {
  const configured = !!secret;
  return {
    configured,
    last4: configured && secret && secret.length >= 4 ? secret.slice(-4) : null,
    updatedAt: configured ? (updatedAt ?? null) : null,
  };
}

/** Comparação timing-safe de strings (assinaturas/tokens). */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Token de convite CSPRNG (§3): 32 bytes url-safe + hash SHA-256 para storage.
 * O token bruto aparece UMA vez (na URL); o banco guarda apenas o hash.
 */
export function generateInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return { token, tokenHash };
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
