/**
 * O hash e o gerador dos tokens de convite (reivindicação da loja e pré-cadastro): UM só lugar. O
 * servidor grava só o hash (SHA-256 em hexadecimal) e compara o hash do que o dono digita; se duas
 * cópias divergirem com o tempo, o convite emitido por uma não abre na outra. Módulo puro (sem
 * servidor, sem banco): também é importado pelo roteiro do e2e (scripts/e2e/emitir-convite.mjs), para
 * o teste provar o caminho real e não uma reimplementação.
 */

/** SHA-256 do texto, em hexadecimal minúsculo (64 caracteres). */
export async function sha256Hex(texto: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Token aleatório em hexadecimal (`bytes` bytes de aleatoriedade segura: 2 caracteres por byte). */
export function tokenAleatorioHex(bytes = 24): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
