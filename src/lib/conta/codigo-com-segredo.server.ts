import { lerAmbiente } from "@/lib/config/ambiente.server";

/** Código de seis dígitos, sem começar por zero (ninguém digita um a menos). */
export function novoCodigo(): string {
  const sorteio = new Uint32Array(1);
  crypto.getRandomValues(sorteio);
  return String(100000 + (sorteio[0]! % 900000));
}

/** O que fica gravado no lugar do código: só confere com o segredo do servidor, e só para aquele dono. */
export async function resumoDoCodigo(codigo: string, dono: string): Promise<string> {
  const segredo = lerAmbiente("OTP_HMAC_SECRET");
  if (!segredo || segredo.length < 16) throw new Error("OTP_HMAC_SECRET ausente ou fraco");
  const chave = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(segredo),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const assinatura = await crypto.subtle.sign(
    "HMAC",
    chave,
    new TextEncoder().encode(`${dono}:${codigo}`),
  );
  return Array.from(new Uint8Array(assinatura))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
