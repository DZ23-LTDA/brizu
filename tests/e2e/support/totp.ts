/**
 * Código de 6 dígitos do segundo fator (TOTP, RFC 6238: HMAC-SHA1, 30 s), como o
 * aplicativo autenticador o calcula, a partir do segredo de TESTE em base32 que o
 * executor sorteou e gravou no banco local (nunca um segredo real).
 */
import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const PASSO_MS = 30_000;

function decodificarBase32(segredo: string): Buffer {
  let bits = "";
  for (const c of segredo.toUpperCase().replace(/=+$/, "")) {
    const v = BASE32.indexOf(c);
    if (v < 0) throw new Error("segredo do fator não é base32");
    bits += v.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** Milissegundos que faltam para o código atual deixar de valer. */
export function msAteTrocar(agora = Date.now()): number {
  return PASSO_MS - (agora % PASSO_MS);
}

export function codigoTotp(segredo: string, agora = Date.now()): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(Math.floor(agora / PASSO_MS)));
  const hmac = createHmac("sha1", decodificarBase32(segredo)).update(contador).digest();
  const deslocamento = hmac[hmac.length - 1]! & 0x0f;
  const valor =
    ((hmac[deslocamento]! & 0x7f) << 24) |
    (hmac[deslocamento + 1]! << 16) |
    (hmac[deslocamento + 2]! << 8) |
    hmac[deslocamento + 3]!;
  return String(valor % 1_000_000).padStart(6, "0");
}
