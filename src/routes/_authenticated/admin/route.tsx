import { AjudaDaTela } from "@/components/admin/ajuda-da-tela";
import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
// avisos sob demanda: o beforeLoad fica no pacote de entrada, e o sonner não pode ir junto
import { toast } from "@/lib/aviso";
import {
  LogOut,
  Menu,
  Scissors,
  Star,
  ChevronDown,
  Inbox,
  Search,
  PanelLeftClose,
  PanelLeftOpen,
  Loader2,
} from "lucide-react";
import { useEffect, useMemo, useState, lazy, Suspense } from "react";
import { useAlturaDoCabecalho } from "@/hooks/use-altura-do-cabecalho";

import { supabase } from "@/integrations/supabase/client";
import { buscaDoEnderecoDoPainel } from "@/lib/loja/link-para-a-tela";
import { rotuloDoPlano } from "@/lib/financeiro/billing/rotulo-do-plano";
import { useEstadoDoPlano } from "@/hooks/use-estado-do-plano";
import { useAuth } from "@/hooks/use-auth";
import { useRoles } from "@/hooks/use-role";
import { useActiveShop } from "@/hooks/use-active-shop";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { textoDoRamo } from "@/lib/loja/ramos";
import { useUserContexts } from "@/hooks/use-contexts";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { NotificationCenter } from "@/components/notification-center";
import { EnablePushButton } from "@/components/push/enable-push-button";
import { CentralHumanaDoCabecalho } from "@/components/admin/central-humana-do-cabecalho";
import { CommandPalette } from "@/components/command-palette";
import { abrirBuscaDoPainel } from "@/lib/comum/busca-do-painel";
import { useFavorites, useRecents, useSidebarCollapsed } from "@/components/admin-nav-state";
import {
  menuDoRamo,
  NAV,
  isGroup,
  filtrarNavPorAcesso,
  flatten,
  type NavEntry,
  type NavLeaf,
} from "@/components/admin-nav-items";
// o head (que fica no JS de entrada) só lê o nome da tela: dos dados, sem ícones
import { rotuloDaTela } from "@/components/admin-nav-dados";
import { AnuncioDeTela } from "@/components/anuncio-de-tela";
import { ID_DO_CONTEUDO } from "@/components/pular-para-conteudo";
import { privatePageMeta } from "@/lib/conteudo/seo";
import { ContextSwitcher } from "@/components/context-switcher";
import { AvisoForaDoAr } from "@/components/aviso-fora-do-ar";
import { AvisoDeExcesso } from "@/components/admin/aviso-de-excesso";
import { AvisoDoPerfil } from "@/components/admin/aviso-do-perfil";
import { ComunicadosDoPainel } from "@/components/comunicados/comunicados-do-painel";
import { TrialBanner } from "@/components/trial-banner";
import { RolesLoadError } from "@/components/rbac/roles-load-error";

import { redirect } from "@tanstack/react-router";
import { getMyRoles } from "@/lib/plataforma/rbac.functions";
import { assertAdminAccess, getContextualAdminRoles } from "@/lib/plataforma/rbac-matrix";
import { rotaSoDaPlataforma } from "@/lib/plataforma/rota-so-da-plataforma";
import { avisoDeTelaSoDaDona, ID_DO_AVISO_SEM_ACESSO } from "@/lib/plataforma/aviso-sem-acesso";
import { getActiveContextKey, setActiveContextKey } from "@/lib/loja/active-context";
import {
  consultaDeContextoSupabase,
  papeisDoContextoAtivoAdmin,
} from "@/lib/conta/papeis-do-contexto-admin";
import { logoutWithLocalCleanup } from "@/lib/conta/logout";
import { relogioDaLoja } from "@/lib/shop-clock";

// traz o sonner: só baixa com o plano vencido
const RegularizarNosAvisos = lazy(() => import("@/components/admin/regularizar-nos-avisos"));

export const Route = createFileRoute("/_authenticated/admin")({
  ssr: false,
  // um só lugar dá título a todas as telas do painel; quem declara o próprio vence
  head: ({ matches }) => privatePageMeta(`${rotuloDaTela(matches.at(-1)?.pathname ?? "")} — Brizu`),
  beforeLoad: async ({ location }) => {
    if (typeof window === "undefined") return;

    const { supabase } = await import("@/integrations/supabase/client");

    // SEC-002 (fail-closed): a versão anterior usava Promise.race de 2s e, no timeout,
    // devolvia `session: null` e retornava ANTES do assertAdminAccess — em rede lenta o
    // gate de RBAC da rota era pulado por completo. getSession() lê o storage local e é
    // rápido; se ainda assim não resolver, NÃO liberamos a rota em silêncio: deixamos o
    // gate bloqueante do AdminLayout (useRoles + assertAdminAccess) decidir.
    const session = await supabase.auth
      .getSession()
      .then((r) => r.data.session)
      .catch(() => null);

    if (!session) return;

    try {
      const { roles } = await getMyRoles();
      // Papéis do CONTEXTO ATIVO (loja da chave conferida no banco), os mesmos do gate do
      // layout. Antes valiam os papéis de TODAS as lojas: admin na loja A e recepção na
      // loja ativa B passava aqui em /admin/servicos.
      const contexto = await papeisDoContextoAtivoAdmin({
        userId: session.user.id,
        papeisDaConta: roles,
        chaveAtiva: getActiveContextKey(),
        consulta: consultaDeContextoSupabase(supabase),
      });
      if (contexto.tipo === "papeis") {
        const check = assertAdminAccess(contexto.papeis, location.pathname);
        if (!check.ok) {
          avisarSeForTelaDaDona(location.pathname);
          throw redirect({ to: check.redirect });
        }
        return;
      }
      // Sem contexto de admin conferido (sem chave, chave inválida ou erro ao ler o banco):
      // a mesma decisão do gate do layout com contexto nulo — só o super_admin da conta
      // passa. Os papéis da conta NUNCA liberam aqui; servem só para dar a quem não é da
      // equipe o mesmo destino de antes. Equipe sem contexto válido vai escolher um.
      const semContexto = assertAdminAccess(
        getContextualAdminRoles(roles, null),
        location.pathname,
      );
      if (semContexto.ok) return;
      const daConta = assertAdminAccess(roles, location.pathname);
      if (!daConta.ok) {
        avisarSeForTelaDaDona(location.pathname);
        throw redirect({ to: daConta.redirect });
      }
      throw redirect({
        to: "/escolher-contexto",
        search: buscaDoEnderecoDoPainel(location.pathname, location.searchStr),
      });
    } catch (e) {
      if (e instanceof Error && e.message.includes("Unauthorized")) {
        // Sessão inválida: o useRequireAuth do layout pai trata o redirect para /login.
        return;
      }
      if (e instanceof Error && e.message.startsWith("Unavailable: auth")) {
        // Auth fora do ar: não é sessão inválida; o gate do AdminLayout (useRoles)
        // mostra o erro com "tentar de novo".
        return;
      }
      throw e;
    }
  },
  component: AdminLayout,
});

/**
 * Avisa (uma vez só, mesmo id) quem tentou abrir uma tela só da dona, em toda recusa (Início,
 * login ou /app). Quem só vai escolher o contexto não é recusado e não recebe o aviso.
 * Só no navegador, e é lá que a recusa acontece nos dois caminhos: a rota é ssr: false, então
 * no F5 ou no link direto o beforeLoad também roda no navegador (no servidor ele sai sem decidir).
 * Antes de o <Toaster> montar, o @/lib/aviso guarda o aviso e o mostra quando ele montar.
 */
function avisarSeForTelaDaDona(pathname: string) {
  if (typeof window === "undefined") return;
  const aviso = avisoDeTelaSoDaDona(pathname);
  if (aviso) toast.info(aviso, { id: ID_DO_AVISO_SEM_ACESSO });
}

function AdminLayout() {
  const cabecalhoRef = useAlturaDoCabecalho();
  const { user } = useAuth();
  const { active: activeCtx, loading: contextsLoading } = useUserContexts();
  // loja da área admin: a do contexto ativo, ou a única possível (nunca a "primeira")
  const { shop, loading, precisaEscolher, error: erroDaLoja } = useActiveShop({ kind: "admin" });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { roles, loading: rolesLoading, error: rolesError, retry: retryRoles } = useRoles();
  const [collapsed, setCollapsed] = useSidebarCollapsed(user?.id);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const recents = useRecents(user?.id, pathname);
  const { favs, isFav, toggle } = useFavorites(user?.id);

  // SEC-002 — Autorização em duas camadas (defense in depth):
  //  1) beforeLoad + assertAdminAccess (rbac-matrix) para o caso normal;
  //  2) este gate bloqueante, que cobre o caso em que a sessão ainda não estava
  //     disponível no beforeLoad. Enquanto os papéis não resolvem nada de admin é
  //     renderizado, e um papel sem permissão é redirecionado — nunca "passa batido".
  //  A autoridade final continua sendo o servidor (RLS + RPCs); isto é camada extra.

  const contextualRoles = getContextualAdminRoles(roles, activeCtx);

  const rbacCheck =
    rolesLoading || contextsLoading || rolesError
      ? null
      : assertAdminAccess(contextualRoles, pathname);

  useEffect(() => {
    if (!rbacCheck || rbacCheck.ok) return;
    avisarSeForTelaDaDona(pathname);
    void navigate({ to: rbacCheck.redirect, replace: true });
  }, [rbacCheck, navigate, pathname]);

  // as telas de loja só montam com a loja resolvida; as da plataforma (/admin/blog, só super_admin) não
  // leem a loja: montam sempre que a trava deixou abrir, mesmo numa conta de plataforma sem loja
  const montaSemLoja = rbacCheck?.ok === true && rotaSoDaPlataforma(pathname);

  // menu = o que a trava deixa abrir para os papéis deste contexto (uma regra só)
  const doRamo = textoDoRamo(shop?.ramos);
  const visibleNav = menuDoRamo(filtrarNavPorAcesso(NAV, contextualRoles), doRamo);
  const flatNav = useMemo(() => flatten(visibleNav), [visibleNav]);

  async function handleLogout() {
    const result = await logoutWithLocalCleanup({
      signOut: () => supabase.auth.signOut({ scope: "local" }),
      clearLocalState: () => {
        setActiveContextKey(null);
        queryClient.clear();
      },
    });
    if (result.ok) toast.success("Você saiu da sua conta.");
    else {
      toast.warning(
        "Os dados locais foram limpos, mas não foi possível confirmar a saída no servidor.",
      );
    }
    await navigate({ to: "/login", replace: true });
  }

  const shopName =
    shop?.name ??
    (loading ? "Carregando..." : precisaEscolher ? "Escolha o estabelecimento" : "Painel");
  // selo pelo estado que o banco resolve (cancelado, inadimplente, teste...)
  const estadoDoPlano = useEstadoDoPlano(shop?.id);
  const seloPlano = rotuloDoPlano(estadoDoPlano);
  const donaOuSocia = contextualRoles.some((papel) => papel === "owner" || papel === "admin");
  const podeEscolherPlano = contextualRoles.some(
    (papel) => papel === "owner" || papel === "manager",
  );

  if (rolesError) return <RolesLoadError onRetry={retryRoles} />;

  // SEC-002: nada de admin é renderizado enquanto os papéis não resolvem, e um papel
  // sem permissão nunca vê a estrutura do painel (o redirect acontece no efeito acima).
  if (rolesLoading || contextsLoading || (rbacCheck && !rbacCheck.ok)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2
          className="h-6 w-6 animate-spin text-muted-foreground"
          aria-label="Verificando permissões"
        />
      </div>
    );
  }

  return (
    <RamosDaTelaProvider value={shop?.ramos}>
      <TooltipProvider delayDuration={200}>
        <div className="min-h-screen bg-background flex">
          <aside
            className={[
              "hidden md:flex md:flex-col md:sticky md:top-0 md:h-screen border-r border-border bg-sidebar transition-[color,background-color,border-color,box-shadow,opacity,transform]",
              collapsed ? "md:w-16" : "md:w-64",
            ].join(" ")}
          >
            <SidebarBody
              shopName={shopName}
              nav={visibleNav}
              flatNav={flatNav}
              favorites={favs}
              isFav={isFav}
              toggleFav={toggle}
              collapsed={collapsed}
              onLogout={handleLogout}
            />
          </aside>

          <div className="flex-1 min-w-0 flex flex-col">
            {/* uma linha só a partir de lg: no tablet, ao lado do menu, os botões encolhiam para 16 px */}
            <header
              ref={cabecalhoRef}
              className="min-h-14 h-auto lg:h-14 border-b border-border bg-background sticky top-0 z-20 flex flex-wrap lg:flex-nowrap items-center px-3 py-2 md:px-5 lg:py-0 gap-2"
            >
              <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
                <SheetTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="md:hidden"
                    aria-label="Abrir menu de navegação"
                  >
                    <Menu className="h-5 w-5" aria-hidden="true" />
                  </Button>
                </SheetTrigger>
                <SheetContent side="left" className="p-0 w-72">
                  <SidebarBody
                    shopName={shopName}
                    nav={visibleNav}
                    flatNav={flatNav}
                    favorites={favs}
                    isFav={isFav}
                    toggleFav={toggle}
                    collapsed={false}
                    onNavigate={() => setMobileOpen(false)}
                    onLogout={handleLogout}
                  />
                </SheetContent>
              </Sheet>

              <Button
                variant="ghost"
                size="icon"
                className="hidden md:inline-flex"
                onClick={() => setCollapsed(!collapsed)}
                title={collapsed ? "Expandir menu" : "Recolher menu"}
              >
                {collapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </Button>

              <div className="flex flex-1 md:flex-initial items-center gap-2 min-w-0">
                <Scissors className="h-4 w-4 text-primary shrink-0" />
                <span className="font-medium truncate">{shopName}</span>
                {seloPlano && (
                  <Badge
                    variant={seloPlano.alerta ? "destructive" : "secondary"}
                    className="ml-1 shrink-0"
                  >
                    {seloPlano.texto}
                  </Badge>
                )}
              </div>

              <Button
                variant="outline"
                size="sm"
                className="ml-2 hidden md:inline-flex gap-2 text-xs text-muted-foreground"
                onClick={abrirBuscaDoPainel}
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Buscar...</span>
                <kbd className="ml-2 rounded border bg-muted px-1.5 py-0.5 text-xs">Ctrl K</kbd>
              </Button>

              <div className="ml-auto flex w-full lg:w-auto min-w-0 flex-nowrap max-md:overflow-x-auto max-md:[scrollbar-width:none] max-md:[&>*]:shrink-0 max-md:[&>[data-ctx]]:shrink md:flex-wrap lg:flex-nowrap max-md:justify-start max-md:[&>:first-child]:ml-auto md:justify-end items-center gap-1 max-[359px]:gap-0">
                {/* F3: no celular a busca some junto com o botão largo; fica o ícone */}
                <Button
                  variant="ghost"
                  size="icon"
                  className="md:hidden"
                  aria-label="Buscar no painel"
                  onClick={abrirBuscaDoPainel}
                >
                  <Search className="h-4 w-4" aria-hidden="true" />
                </Button>
                <ContextSwitcher compact soIconeNoEstreito />
                {/* F3: havia dois atalhos (Inbox e Bot) para a mesma /admin/atendimento */}
                <Button
                  asChild
                  size="sm"
                  variant="ghost"
                  aria-label="Conversas"
                  title="Conversas"
                  className="any-pointer-coarse:min-w-11"
                >
                  <Link to="/admin/atendimento">
                    <Inbox className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </Button>
                <EnablePushButton shopId={shop?.id} size="icon" variant="ghost" />
                {/* central humana: só com a loja resolvida (no estado "escolha a loja" nada de loja roda) */}
                <CentralHumanaDoCabecalho shopId={shop?.id} />
                <NotificationCenter />
              </div>
            </header>

            <main id={ID_DO_CONTEUDO} tabIndex={-1} className="flex-1 min-w-0 outline-none">
              <div className="p-4 pb-24 md:p-6 max-w-7xl mx-auto w-full">
                <ComunicadosDoPainel shopId={shop?.id} fuso={relogioDaLoja(shop)} />
                <AvisoForaDoAr shopId={shop?.id} falaComOSuporte={donaOuSocia}>
                  {shop && (
                    <TrialBanner
                      shopId={shop.id}
                      fuso={shop.timezone}
                      podeEscolherPlano={podeEscolherPlano}
                    />
                  )}
                  {shop && <AvisoDoPerfil shopId={shop.id} />}
                  {donaOuSocia && shop && <AvisoDeExcesso shopId={shop.id} fuso={shop.timezone} />}
                  {podeEscolherPlano && estadoDoPlano?.access === "RESTRICTED" && (
                    <Suspense fallback={null}>
                      <RegularizarNosAvisos />
                    </Suspense>
                  )}
                </AvisoForaDoAr>
                {/* As telas de loja só montam com a loja admin resolvida: nada consulta
                  ou grava sem loja (nem durante o carregamento, nem sem escolha). */}
                {montaSemLoja ? (
                  <Outlet />
                ) : precisaEscolher ? (
                  // mais de uma loja e nenhuma escolhida: o painel não adivinha a loja
                  // (antes caía na "primeira"); a pessoa escolhe no seletor
                  <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted px-4 py-3 text-sm">
                    <span role="status">
                      Você tem acesso a mais de um estabelecimento. Escolha o estabelecimento para
                      continuar:
                    </span>
                    <ContextSwitcher compact />
                  </div>
                ) : shop?.id ? (
                  <>
                    <AjudaDaTela shopId={shop.id} />
                    <Outlet />
                  </>
                ) : erroDaLoja ? (
                  // falha ao ler a loja não é "sem loja": nunca oferecer cadastrar outra
                  <div
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm"
                  >
                    Não foi possível carregar o estabelecimento agora.{" "}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => window.location.reload()}
                    >
                      Tentar de novo
                    </button>
                  </div>
                ) : loading ? (
                  <div className="flex justify-center py-12">
                    <Loader2
                      className="h-6 w-6 animate-spin text-muted-foreground"
                      aria-label="Carregando o estabelecimento"
                    />
                  </div>
                ) : (
                  <div
                    role="status"
                    className="rounded-md border border-border bg-muted px-4 py-3 text-sm"
                  >
                    Nenhum estabelecimento encontrado para a sua conta.{" "}
                    <Link
                      to="/configurar"
                      search={{ passo: undefined, gcal: undefined }}
                      className="underline"
                    >
                      Cadastrar um estabelecimento
                    </Link>
                  </div>
                )}
              </div>
            </main>
          </div>

          <AnuncioDeTela tela={doRamo(rotuloDaTela(pathname))} />
          <CommandPalette flatNav={flatNav} favorites={favs} recents={recents} />
        </div>
      </TooltipProvider>
    </RamosDaTelaProvider>
  );
}

function SidebarBody({
  shopName,
  nav,
  flatNav,
  favorites,
  isFav,
  toggleFav,
  collapsed,
  onNavigate,
  onLogout,
}: {
  shopName: string;
  nav: NavEntry[];
  flatNav: NavLeaf[];
  favorites: string[];
  isFav: (to: string) => boolean;
  toggleFav: (to: string) => void;
  collapsed: boolean;
  onNavigate?: () => void;
  onLogout: () => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isActive = (to: string, exact?: boolean) =>
    exact ? pathname === to : pathname === to || pathname.startsWith(to + "/");
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [q, setQ] = useState("");

  const searching = q.trim().length > 0;
  const matches = searching
    ? flatNav.filter((n) => n.label.toLowerCase().includes(q.toLowerCase()))
    : [];

  const favItems = flatNav.filter((n) => favorites.includes(n.to));

  return (
    <div className="flex flex-col h-full">
      <div
        className={`${collapsed ? "px-2" : "px-5"} py-4 border-b border-sidebar-border shrink-0`}
      >
        <div className="flex items-center gap-2 font-semibold">
          <Scissors className="h-5 w-5 text-primary shrink-0" />
          {!collapsed && <span className="truncate">{shopName}</span>}
        </div>
        {!collapsed && (
          <p className="text-xs text-sidebar-foreground/70 mt-0.5">Painel administrativo</p>
        )}
      </div>

      {!collapsed && (
        <div className="px-2 pt-2 shrink-0">
          <div className="relative">
            <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="Pesquisar módulos..."
              aria-label="Pesquisar módulos"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="pl-7 h-8 text-xs"
            />
          </div>
        </div>
      )}

      <nav className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2 py-2 space-y-0.5">
        {searching ? (
          <div className="space-y-0.5">
            {matches.length === 0 && (
              <p className="text-xs text-muted-foreground px-3 py-2">Nenhum módulo.</p>
            )}
            {matches.map((leaf) => (
              <LeafRow
                key={leaf.to}
                leaf={leaf}
                active={isActive(leaf.to, leaf.exact)}
                collapsed={false}
                isFav={isFav(leaf.to)}
                toggleFav={toggleFav}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        ) : (
          <>
            {!collapsed && favItems.length > 0 && (
              <div className="mb-2">
                <p className="px-3 pt-1 pb-1 text-xs text-sidebar-foreground/70">Favoritos</p>
                {favItems.map((leaf) => (
                  <LeafRow
                    key={`fav-${leaf.to}`}
                    leaf={leaf}
                    active={isActive(leaf.to, leaf.exact)}
                    collapsed={false}
                    isFav
                    toggleFav={toggleFav}
                    onNavigate={onNavigate}
                  />
                ))}
                <div className="my-2 border-t border-sidebar-border" />
              </div>
            )}

            {nav.map((entry) => {
              if (!isGroup(entry)) {
                return (
                  <LeafRow
                    key={entry.to}
                    leaf={entry}
                    active={isActive(entry.to, entry.exact)}
                    collapsed={collapsed}
                    isFav={isFav(entry.to)}
                    toggleFav={toggleFav}
                    onNavigate={onNavigate}
                  />
                );
              }

              const GroupIcon = entry.icon;
              const hasActiveChild = entry.children.some((c) => isActive(c.to));
              const isOpen = openMap[entry.id] ?? hasActiveChild;

              if (collapsed) {
                return (
                  <Tooltip key={entry.id}>
                    <TooltipTrigger asChild>
                      <button
                        aria-label={entry.label}
                        className="w-full flex items-center justify-center rounded-md p-2 text-sidebar-foreground hover:bg-sidebar-accent any-pointer-coarse:min-h-11"
                      >
                        <GroupIcon className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right">{entry.label}</TooltipContent>
                  </Tooltip>
                );
              }
              return (
                <Collapsible
                  key={entry.id}
                  open={isOpen}
                  onOpenChange={(v) => setOpenMap((m) => ({ ...m, [entry.id]: v }))}
                >
                  <CollapsibleTrigger className="w-full flex items-center gap-3 rounded-md px-3 py-2 text-sm text-sidebar-foreground hover:bg-sidebar-accent group any-pointer-coarse:min-h-11">
                    <GroupIcon className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1 text-left line-clamp-2 break-words">
                      {entry.label}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=closed]:-rotate-90 opacity-60" />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="pl-3 mt-0.5 space-y-0.5">
                    {entry.children.map((child) => (
                      <LeafRow
                        key={child.to}
                        leaf={child}
                        active={isActive(child.to)}
                        collapsed={false}
                        nested
                        isFav={isFav(child.to)}
                        toggleFav={toggleFav}
                        onNavigate={onNavigate}
                      />
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              );
            })}
          </>
        )}
      </nav>

      <div className="p-2 border-t border-sidebar-border shrink-0">
        <Button
          variant="ghost"
          className={collapsed ? "w-full justify-center px-0" : "w-full justify-start"}
          onClick={onLogout}
        >
          <LogOut className="h-4 w-4" />
          {!collapsed && <span className="ml-2">Sair</span>}
        </Button>
      </div>
    </div>
  );
}

function LeafRow({
  leaf,
  active,
  collapsed,
  nested,
  isFav,
  toggleFav,
  onNavigate,
}: {
  leaf: NavLeaf;
  active: boolean;
  collapsed: boolean;
  nested?: boolean;
  isFav: boolean;
  toggleFav: (to: string) => void;
  onNavigate?: () => void;
}) {
  const Icon = leaf.icon;
  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to={leaf.to}
            onClick={onNavigate}
            aria-label={leaf.label}
            className={[
              "flex items-center justify-center rounded-md p-2 transition-colors any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11",
              active
                ? "bg-primary text-primary-foreground"
                : "text-sidebar-foreground hover:bg-sidebar-accent",
            ].join(" ")}
          >
            <Icon className="h-4 w-4" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">{leaf.label}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <div className="group flex items-center">
      <Link
        to={leaf.to}
        onClick={onNavigate}
        className={[
          "flex items-center gap-2 rounded-md py-1.5 text-[13px] transition-colors flex-1 min-w-0 any-pointer-coarse:min-h-11",
          nested ? "pl-7 pr-2" : "px-3 py-2 text-sm gap-3",
          active
            ? nested
              ? "bg-primary/10 text-primary font-medium"
              : "bg-primary text-primary-foreground font-medium"
            : "text-sidebar-foreground hover:bg-sidebar-accent",
        ].join(" ")}
      >
        <Icon className={nested ? "h-3.5 w-3.5 shrink-0 opacity-70" : "h-4 w-4 shrink-0"} />
        <span className="min-w-0 line-clamp-2 break-words">{leaf.label}</span>
      </Link>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleFav(leaf.to);
        }}
        // em toque não há "passar o mouse": a estrela aparece sempre e tem 44 px
        className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 px-1.5 text-sidebar-foreground/70 hover:text-status-aviso-fg transition any-pointer-coarse:flex any-pointer-coarse:h-11 any-pointer-coarse:w-11 any-pointer-coarse:shrink-0 any-pointer-coarse:items-center any-pointer-coarse:justify-center any-pointer-coarse:opacity-100"
        title={isFav ? "Remover dos favoritos" : "Adicionar aos favoritos"}
        aria-label={
          isFav ? `Remover ${leaf.label} dos favoritos` : `Adicionar ${leaf.label} aos favoritos`
        }
      >
        <Star
          className={`h-3.5 w-3.5 ${isFav ? "fill-nivel-ouro text-nivel-ouro-contorno opacity-100" : ""}`}
        />
      </button>
    </div>
  );
}
