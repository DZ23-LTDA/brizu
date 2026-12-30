/**
 * Transição entre as telas da conta do cliente (/app), como num app de celular: indo para uma
 * aba à direita (ou para uma tela de dentro) a nova entra pela direita; voltando, a atual sai.
 * O desenho do movimento fica em styles.css (procure por "frente" e "tras").
 */

/** Na mesma ordem da barra de abas em routes/_authenticated/app/route.tsx. */
export const ABAS_DO_CLIENTE = [
  "/app",
  "/app/agendar",
  "/app/historico",
  "/app/pacotes",
  "/app/fidelidade",
  "/app/perfil",
];

/**
 * Sem os tipos de transição o roteador cairia na transição padrão do navegador, em todas as
 * páginas. Nesses navegadores a transição fica desligada.
 */
export const temTiposDeTransicao = () =>
  typeof window !== "undefined" &&
  Boolean(window.CSS?.supports?.("selector(:active-view-transition-type(a))"));

const semBarraFinal = (caminho: string) => caminho.replace(/(.)\/$/, "$1");

/** Telas que não são abas (pagamento, pontos) ficam "dentro", depois da última aba. */
function posicao(caminho: string) {
  const aba = ABAS_DO_CLIENTE.indexOf(caminho);
  return aba === -1 ? ABAS_DO_CLIENTE.length : aba;
}

const dentroDaConta = (caminho: string) => caminho === "/app" || caminho.startsWith("/app/");

/** `false` = troca sem animação: fora da conta, mesma tela ou pedido de menos movimento. */
export function tiposDaTransicao(
  de: string | undefined,
  para: string,
): Array<"frente" | "tras"> | false {
  if (de === undefined) return false;
  const origem = semBarraFinal(de);
  const destino = semBarraFinal(para);
  if (origem === destino || !dentroDaConta(origem) || !dentroDaConta(destino)) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return false;
  return [posicao(destino) < posicao(origem) ? "tras" : "frente"];
}
