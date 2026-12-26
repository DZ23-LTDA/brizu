/** Reuse a key only while the exact public booking request stays the same. */
export type BookingAttempt = { payload: string; key: string };

export function keyForBookingAttempt(
  previous: BookingAttempt | null,
  payload: unknown,
  newKey: () => string,
): BookingAttempt {
  const serialized = JSON.stringify(payload);
  if (previous?.payload === serialized) return previous;
  return { payload: serialized, key: newKey() };
}

/**
 * A chave sobrevive à página recarregada: se a rede cair depois de o servidor criar a
 * reserva, a repetição com a MESMA chave devolve a reserva já criada. Com a chave só na
 * memória, recarregar gerava outra chave e o servidor respondia "horário ocupado" sobre a
 * própria reserva da pessoa. O que vai para o armazenamento da aba é a chave e um resumo
 * (SHA-256) do pedido, nunca nome, telefone nem e-mail em claro. Ressalva: telefone tem
 * pouca entropia, então o resumo de um pedido com telefone PODE ser revertido por força
 * bruta por quem conseguir ler este armazenamento. Aceitável porque o sessionStorage é só
 * desta aba, no aparelho da própria pessoa, e o mesmo nome e telefone já estão na tela e na
 * memória dela; some ao fechar a aba e ao agendar. Um script da mesma origem (XSS) leria isso,
 * mas leria também o formulário. Não usar para dado de outra pessoa.
 */
const CHAVE_DA_TENTATIVA = "brizu:tentativa-de-agendamento";
/** Uma por loja: tentar outra loja na mesma aba não apaga a tentativa pendente desta. */
const chaveDaLoja = (shopId: string) => `${CHAVE_DA_TENTATIVA}:${shopId}`;

type Guardada = { shopId: string; attempt: BookingAttempt };

/** Resumo do pedido para comparar sem guardar dado pessoal; null se o navegador não tem SHA-256. */
export async function resumoDoPedido(payload: unknown): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    const hash = new Uint8Array(await subtle.digest("SHA-256", bytes));
    return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    // WebView antigo com SubtleCrypto parcial: agendar nunca depende do resumo
    return null;
  }
}

export function lerTentativaGuardada(shopId: string): BookingAttempt | null {
  try {
    const bruto = window.sessionStorage.getItem(chaveDaLoja(shopId));
    if (!bruto) return null;
    const lida = JSON.parse(bruto) as Partial<Guardada> | null;
    const a = lida?.attempt;
    return lida?.shopId === shopId && typeof a?.payload === "string" && typeof a.key === "string"
      ? { payload: a.payload, key: a.key }
      : null;
  } catch {
    return null;
  }
}

export function guardarTentativa(shopId: string, attempt: BookingAttempt): void {
  try {
    window.sessionStorage.setItem(chaveDaLoja(shopId), JSON.stringify({ shopId, attempt }));
  } catch {
    // aba privada ou cota cheia: a chave vale só até recarregar, como antes
  }
}

/**
 * Agendou: a chave cumpriu o papel. Reusar a mesma num pedido igual devolveria a reserva velha.
 * Com `key`, só apaga se a guardada for ESSA: a resposta tardia de um envio abandonado não
 * pode levar a chave do envio mais novo (que ainda pode precisar do replay).
 */
export function esquecerTentativa(shopId: string, key?: string): void {
  try {
    if (key !== undefined && lerTentativaGuardada(shopId)?.key !== key) return;
    window.sessionStorage.removeItem(chaveDaLoja(shopId));
  } catch {
    // armazenamento bloqueado: nada a limpar
  }
}
