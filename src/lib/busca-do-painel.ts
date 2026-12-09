/**
 * Abre a busca do painel a partir de um botão (o largo no computador e o ícone
 * no celular). Antes o botão simulava um Ctrl+K com KeyboardEvent sintético,
 * que alternava a paleta (abria e fechava) e dependia do atalho de teclado.
 */
export const EVENTO_ABRIR_BUSCA = "brizu:abrir-busca";

export function abrirBuscaDoPainel() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(EVENTO_ABRIR_BUSCA));
}
