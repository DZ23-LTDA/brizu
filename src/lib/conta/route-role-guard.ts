import { redirect } from "@tanstack/react-router";
import { FALTA_SEGUNDO_FATOR } from "@/lib/conta/erro-de-sessao";
import { TELA_DO_SEGUNDO_FATOR } from "@/lib/conta/segundo-fator-na-entrada";
import { getMyRoles, type AppRoleStr } from "@/lib/plataforma/rbac.functions";

const ESPERA_DA_SAIDA_MS = 10_000;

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
  /** A tela pedida, do `location` do beforeLoad. */
  aqui: string;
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
      throw redirect({ to: opts.semPermissao });
    }
  } catch (e) {
    if (e && typeof e === "object" && "to" in e) throw e;

    // Falta o segundo fator: attachSupabaseAuth já mandou a página para a tela do código, com a volta para cá, e a rota espera essa saída sem
    // abrir. Ir para /sem-acesso no meio trocaria a volta, e a pessoa confirmaria o código para ler que não tem acesso. Se a saída não
    // aconteceu (cancelada, ou a pessoa voltou pelo navegador), a guarda leva.
    if (e instanceof Error && e.message === FALTA_SEGUNDO_FATOR) {
      await new Promise((ok) => setTimeout(ok, ESPERA_DA_SAIDA_MS));
      throw redirect({ to: TELA_DO_SEGUNDO_FATOR, search: { redirect: opts.aqui } });
    }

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
    throw redirect({ to: "/sem-acesso" });
  }
}
