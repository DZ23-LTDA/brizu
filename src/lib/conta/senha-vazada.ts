import { finaisDeSenhaVazada } from "@/lib/conta/senha-vazada.functions";

export const MENSAGEM_SENHA_VAZADA =
  "Esta senha já apareceu em vazamentos de outros sites. Escolha outra.";

/** Acima do prazo do servidor: só conta quando é o nosso servidor que não responde. */
const PRAZO_MS = 4000;

/**
 * A senha está numa lista de vazamentos? Se a conferência não puder ser feita (serviço fora, lento, sem rede),
 * responde não: a queda de um serviço de terceiros não pode impedir ninguém de criar conta ou trocar a
 * senha. O limite de tamanho e o Auth continuam valendo.
 */
export async function senhaVazada(senha: string): Promise<boolean> {
  try {
    const bytes = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(senha));
    const hash = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    const finais = await finaisDeSenhaVazada({
      data: { prefixo: hash.slice(0, 5) },
      signal: AbortSignal.timeout(PRAZO_MS),
    });
    return finais?.includes(hash.slice(5)) ?? false;
  } catch {
    return false;
  }
}
