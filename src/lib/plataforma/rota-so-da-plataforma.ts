/**
 * Telas do painel (/admin) que são da PLATAFORMA e não de uma loja: só o super_admin as abre
 * (PLATFORM_ONLY_PATHS em rbac-matrix.ts, que decide o acesso) e elas não leem a loja ativa. O
 * layout do painel só monta as telas com uma loja resolvida; para estas rotas ele monta mesmo sem
 * loja, senão o único papel que pode abri-las, uma conta de plataforma sem loja, só veria
 * "Nenhuma loja encontrada para a sua conta".
 *
 * A lista é mantida à mão: tests/unit/rota-so-da-plataforma.test.ts prova que cada rota daqui é de
 * fato negada a todo papel que não é super_admin.
 */
export const ROTAS_SO_DA_PLATAFORMA = ["/admin/blog"] as const;

export function rotaSoDaPlataforma(pathname: string): boolean {
  return ROTAS_SO_DA_PLATAFORMA.some((p) => pathname === p || pathname.startsWith(p + "/"));
}
