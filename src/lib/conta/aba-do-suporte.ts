/**
 * A aba em que a equipe do Brizu está na conta de outra pessoa (item 1.165). A sessão fica no sessionStorage, com
 * chave própria: vale só nesta aba, não derruba a sessão de quem abriu e some quando a aba fecha.
 */
export const CHAVE_DO_SUPORTE = "brizu-suporte-auth";
const MARCA = "brizu-suporte";

/** Continua verdadeiro depois que o acesso termina: a aba nunca vira, calada, a conta de quem abriu. */
export function emSuporte(): boolean {
  try {
    return typeof window !== "undefined" && window.sessionStorage.getItem(MARCA) !== null;
  } catch {
    return false;
  }
}

/** Texto livre sobre o cliente pode trazer saúde: na aba do suporte a tela diz isto no lugar dela. */
export const OBSERVACAO_OCULTA = "Observação oculta para o suporte";
export const MOTIVO_OCULTO = "Motivo oculto para o suporte";
export const LISTA_OCULTA = "Esta lista fica oculta para o suporte.";
export const CODIGO_OCULTO = "O código de chegada fica oculto para o suporte.";

export function marcarAbaDoSuporte(): void {
  window.sessionStorage.setItem(MARCA, "1");
}

export function limparAbaDoSuporte(): void {
  try {
    window.sessionStorage.removeItem(CHAVE_DO_SUPORTE);
    window.sessionStorage.removeItem(MARCA);
  } catch {
    // armazenamento bloqueado: nada foi guardado, e quem chamou ainda tem de encerrar o acesso
  }
}
