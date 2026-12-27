import { isOwnerOnlyPath } from "@/lib/plataforma/rbac-matrix";

/**
 * Quem cai numa tela só da dona (OWNER_ONLY_PATHS) lê por quê e a quem pedir, em vez de um
 * redirecionamento mudo, seja qual for o destino da recusa (Início, login ou /app; decisão do
 * orquestrador, 24/12). Nas outras recusas não há aviso: o menu já não oferece a tela.
 */
export function avisoDeTelaSoDaDona(pathname: string): string | null {
  return isOwnerOnlyPath(pathname)
    ? "Esta tela é só da dona do estabelecimento. Se você precisa do que está nela, peça a ela."
    : null;
}

/** id fixo: o aviso do beforeLoad e o do layout viram um só */
export const ID_DO_AVISO_SEM_ACESSO = "aviso-tela-so-da-dona";
