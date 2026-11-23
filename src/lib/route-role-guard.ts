import { redirect } from "@tanstack/react-router";
import { getMyRoles, type AppRoleStr } from "@/lib/rbac.functions";

/**
 * Guarda de papel para `beforeLoad`, com a regra que o F5 exige.
 *
 * `getMyRoles` passa por `requireSupabaseAuth`, que exige o header
 * `Authorization`. Quem põe esse header é `attachSupabaseAuth` — um middleware
 * de CLIENTE. Durante o SSR ele não roda, e o token de sessão vive em
 * `localStorage`, onde o servidor não alcança.
 *
 * Consequência medida em ensaio, com o cliente logado e a tela funcionando:
 *
 *   navegação do router  -> /app        (agendamento, Remarcar, Cancelar)
 *   F5 na mesma URL      -> /login      (sb-...-auth-token intacto no storage)
 *
 * Ou seja: recarregar, abrir em nova aba ou clicar num link salvo deslogava o
 * usuário na aparência. A sessão nunca tinha caído; a rota é que não sabia
 * enxergá-la. Vale para `/app`, `/professional` e `/platform` — a `/admin` já
 * tinha o tratamento (SEC-002) e era a única que sobrevivia ao refresh.
 *
 * Não é afrouxamento de segurança: a autoridade é o servidor — RLS e as RPCs.
 * Este gate é de experiência, e continua fail-closed no cliente, onde consegue
 * de fato responder a pergunta.
 */
export async function guardaDePapel(opts: {
  permitidos: AppRoleStr[];
  /** Para onde mandar quem está logado mas não tem o papel. */
  semPermissao: string;
}): Promise<void> {
  // No servidor não há como autenticar: deixa passar e o gate do cliente decide.
  if (typeof window === "undefined") return;

  const { supabase } = await import("@/integrations/supabase/client");
  const sessao = await supabase.auth
    .getSession()
    .then((r) => r.data.session)
    .catch(() => null);

  // Sem sessão: `useRequireAuth` do layout `_authenticated` cuida do /login,
  // preservando o `redirect` de volta. Redirecionar daqui perderia o destino.
  if (!sessao) return;

  try {
    const { roles } = await getMyRoles();
    if (roles.length === 0 || !roles.some((r) => opts.permitidos.includes(r))) {
      throw redirect({ to: opts.semPermissao as never });
    }
  } catch (e) {
    if (e && typeof e === "object" && "to" in e) throw e;

    /*
     * FALHA AO DESCOBRIR O PAPEL = NÃO DEIXA PASSAR.
     *
     * Antes este caminho fazia `return` — se `getMyRoles()` falhasse (token
     * expirado, erro de rede, RPC fora), a rota ABRIA. Fail-open, enquanto o
     * comentário do arquivo dizia "fail-closed no cliente": o código
     * contradizia o comentário.
     *
     * Medido em produção (GOAL-NEXT-01, risco R1) com conta SINTÉTICA de teste
     * que é admin de loja e NÃO é super_admin:
     *   url_final = https://adm.dz23.com.br/platform   (não redirecionou)
     *   tela      = cadastro do segundo fator (QR)
     * O §10.1.1 do Goal proíbe: "conta comum deve ser bloqueada antes de
     * MfaGate, QR, segredo, menu e módulos".
     *
     * Sem saber o papel, vai para `sem-acesso` — pública de propósito desde o
     * P1-15, explica ao usuário e não faz loop.
     */
    throw redirect({ to: "/sem-acesso" as never });
  }
}
