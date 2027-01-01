// Centralized RBAC matrix. Server-side enforced via beforeLoad gates.
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";
import type { UserContext } from "@/lib/loja/active-context";

const ADMIN_PRIVILEGED: AppRoleStr[] = ["super_admin", "owner", "admin", "manager"];
const OWNER_ONLY: AppRoleStr[] = ["super_admin", "owner"];

/**
 * Shop permissions must follow the selected shop context. `getMyRoles` is an
 * account-wide inventory and may contain a privileged role from another shop;
 * using it directly would let that role elevate a reception context.
 */
export function getContextualAdminRoles(
  accountRoles: AppRoleStr[],
  activeContext: UserContext | null,
): AppRoleStr[] {
  const scoped = new Set<AppRoleStr>();
  if (accountRoles.includes("super_admin")) scoped.add("super_admin");

  if (activeContext?.kind === "admin") {
    const contextRole = activeContext.role;
    if (
      contextRole === "owner" ||
      contextRole === "admin" ||
      contextRole === "manager" ||
      contextRole === "reception"
    ) {
      scoped.add(contextRole);
    }
  }

  return [...scoped];
}

// Rotas que reception PODE acessar dentro de /admin.
// Decisão do orquestrador (02/12/2026): a recepção NÃO abre /admin/whatsapp (conectar
// número, QR, teste de conexão) nem /admin/mensagens (campanhas, envio em massa); mantém as
// conversas (atendimento, Sofia) e os lembretes; passa a abrir as próprias preferências, a
// operação do dia e o QR de check-in.
const RECEPTION_ALLOWED = new Set<string>([
  "/admin",
  "/admin/agenda",
  "/admin/hoje",
  "/admin/atendimento",
  "/admin/comandas",
  "/admin/caixa",
  "/admin/fila",
  "/admin/clientes",
  "/admin/grupos",
  // inclui no clube e marca "recebi"; os planos e o encerramento são da gestão (20261124003486)
  "/admin/clubes",
  "/admin/lembretes",
  "/admin/preferencias",
  // Prefixo, não rota: libera /admin/checkin-qr/$appointmentId
  "/admin/checkin-qr",
  // vende pelo preço do catálogo, com a chave da dona, e usa sessão; não cancela (20261124003475, item 1.215)
  "/admin/pacotes-vendidos",
  // só vê quem atende em cada horário, sem a comissão da tela Profissionais (20261124003704, item 1.704)
  "/admin/horarios-da-equipe",
  // /admin/sofia/$threadId (a conversa da Sofia) saiu daqui em 17/12/2026 (I1, decisão do
  // orquestrador): fechada até o I1 fechar; ver src/lib/sofia/sofia-telas-internas.ts.
]);

// Rotas restritas a owner (financeiro, integrações, configurações sensíveis)
const OWNER_ONLY_PATHS = [
  "/admin/financeiro",
  "/admin/configuracoes",
  "/admin/assinaturas",
  "/admin/acessos",
  "/admin/protecao",
  "/admin/whatsapp-templates",
  // comissões e relatórios: o banco só entrega os números à dona principal (commissions e
  // finance_entries); aberta para admin e gerente, a tela mostrava zero (R59 item 15)
  "/admin/comissoes",
  // só a dona e a sócia definem e veem as metas de todos (20261124003441)
  "/admin/metas",
  "/admin/relatorios",
];

// Dona, sócia e administração; gerência e recepção não veem (decisão da dona, 26/12/2026, R66)
const OWNER_AND_ADMIN_PATHS = ["/admin/nota-fiscal"];

// Recursos institucionais sem shop_id pertencem a plataforma. Um papel
// `admin` de loja e global por compatibilidade, portanto nao basta para abrir
// estas telas.
const PLATFORM_ONLY_PATHS = ["/admin/blog"];

export function isOwnerOnlyPath(pathname: string): boolean {
  return OWNER_ONLY_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

function isReceptionAllowed(pathname: string): boolean {
  if (RECEPTION_ALLOWED.has(pathname)) return true;
  // permite subrotas das rotas allow-listadas
  for (const p of RECEPTION_ALLOWED) {
    // `/admin` is the exact dashboard route. Treating it as a prefix would
    // silently allow every admin page, including services and settings.
    if (p !== "/admin" && pathname.startsWith(p + "/")) return true;
  }
  return false;
}

export function assertAdminAccess(
  roles: AppRoleStr[],
  pathname: string,
): { ok: true } | { ok: false; redirect: "/login" | "/app" | "/admin" } {
  if (roles.length === 0) return { ok: false, redirect: "/login" };

  const isPrivileged = roles.some((r) => ADMIN_PRIVILEGED.includes(r));
  const isReception = roles.includes("reception");

  if (!isPrivileged && !isReception) return { ok: false, redirect: "/app" };

  if (
    PLATFORM_ONLY_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/")) &&
    !roles.includes("super_admin")
  ) {
    return { ok: false, redirect: "/admin" };
  }

  // owner-only paths
  if (isOwnerOnlyPath(pathname)) {
    const isOwner = roles.some((r) => OWNER_ONLY.includes(r));
    if (!isOwner) return { ok: false, redirect: "/admin" };
  }

  if (
    OWNER_AND_ADMIN_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/")) &&
    !roles.some((r) => r === "admin" || OWNER_ONLY.includes(r))
  ) {
    return { ok: false, redirect: "/admin" };
  }

  // reception sem privilégio: só rotas allow-listadas
  if (!isPrivileged && isReception && !isReceptionAllowed(pathname)) {
    return { ok: false, redirect: "/admin" };
  }

  return { ok: true };
}

/**
 * O papel abre esta rota do admin? É a MESMA decisão da trava (`assertAdminAccess`), sem
 * regra própria: o menu usa esta função para mostrar só o que a trava deixa abrir, e nunca
 * um item que redireciona nem esconde um que abre.
 */
export function podeAbrirRotaAdmin(roles: AppRoleStr[], pathname: string): boolean {
  return assertAdminAccess(roles, pathname).ok;
}
