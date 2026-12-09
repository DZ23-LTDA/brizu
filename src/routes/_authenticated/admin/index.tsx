import { EM_ABERTO } from "@/lib/estados-agendamento";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  DollarSign,
  GripVertical,
  Star,
  UserCheck,
  Users,
  Clock,
  ChevronRight,
  MessageSquare,
  ShieldCheck,
  Brain,
  Play,
  CheckCircle2,
  AlertCircle,
  Settings2,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney, formatTimeBR } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useFavorites } from "@/components/admin-nav-state";
import { findLeaf, reordenarFavoritosVisiveis } from "@/components/admin-nav-items";
import { useRoles } from "@/hooks/use-role";
import { useUserContexts } from "@/hooks/use-contexts";
import { getContextualAdminRoles, podeAbrirRotaAdmin } from "@/lib/rbac-matrix";
import type { AppRoleStr } from "@/lib/rbac.functions";
import { PublicBookingLink } from "@/components/shop/public-booking-link";
import { type BackendAvailability } from "@/lib/contracts/backend-contract";
import { getDashboardIntegrationHealth } from "@/lib/dashboard-health.functions";
import { SinalEFaltas } from "@/components/admin/sinal-e-faltas";
import { FaturamentoDoPeriodo } from "@/components/admin/faturamento-do-periodo";
import { faturamentoPorDia } from "@/lib/faturamento-diario";
import { janelaDoPeriodo, lerAtendimentosDoPeriodo, taxaDeFaltas } from "@/lib/inicio-periodo";
import { instanteNaLoja, somarDias } from "@/lib/shop-clock";
import { SeletorDePeriodo, type Periodo } from "@/components/admin/seletor-de-periodo";

export const Route = createFileRoute("/_authenticated/admin/")({
  component: AdminDashboard,
});

type UpcomingAppointment = {
  id: string;
  starts_at: string;
  status: string;
  client: { name: string } | null;
  professional: { name: string } | null;
  service: { name: string } | null;
};

function AdminDashboard() {
  const { user } = useAuth();
  const { shop, loading: loadingShop } = useActiveShop({ kind: "admin" });
  const getIntegrationHealth = useServerFn(getDashboardIntegrationHealth);
  const integrationHealth = useQuery({
    queryKey: ["dashboard-integration-health", shop?.id],
    enabled: !!shop?.id,
    queryFn: () => getIntegrationHealth({ data: { shopId: shop!.id } }),
    refetchInterval: 30_000,
  });
  const [statsCarregados, setStatsCarregados] = useState<{
    loja: string;
    /** período a que os números do gráfico pertencem */
    periodo: number;
    todayCount: number;
    todayRevenue: number;
    clientsCount: number;
    noShowRate: number;
    dailyRevenue: Array<{ date: string; amount: number }>;
    nextAppointments: UpcomingAppointment[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<Periodo>(30);
  // números presos à loja E ao período que os carregaram: na troca de um ou de
  // outro, os anteriores somem na hora (nunca a taxa de 30 dias sob "7 dias")
  const stats =
    statsCarregados && statsCarregados.loja === shop?.id && statsCarregados.periodo === period
      ? statsCarregados
      : null;
  // entre a troca e o efeito que liga o "carregando": já conta como lendo
  const lendo = loading || (!!statsCarregados && !stats && !error);
  // "Tentar de novo" relê os indicadores (PLANO-BRIZU 2.3b)
  const [tentativa, setTentativa] = useState(0);
  // indicador que não carregou mostra "—", nunca R$ 0,00 / 0.0% (PLANO-BRIZU 2.3b)
  const indicador = (valor: (s: NonNullable<typeof stats>) => string) =>
    lendo ? "..." : error || !stats ? "—" : valor(stats);

  useEffect(() => {
    if (loadingShop) return;
    if (!shop) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const now = new Date();
        // período fechado em "agora", no relógio da loja: os últimos N dias
        // contando hoje (o futuro não entra nas faltas nem no faturamento)
        const { hoje, primeiroDia, desde: periodStart } = janelaDoPeriodo(period, now);
        // "hoje" também no relógio da loja, como o gráfico (não no do navegador)
        const startOfDay = instanteNaLoja(hoje, "00:00");
        const startOfTomorrow = instanteNaLoja(somarDias(hoje, 1), "00:00");
        const threeHoursFromNow = new Date(now.getTime() + 3 * 60 * 60 * 1000);

        const [todayAppts, nextAppts, periodList, clients] = await Promise.all([
          supabase
            .from("appointments")
            .select("id, price, status")
            .eq("shop_id", shop.id)
            .gte("starts_at", startOfDay.toISOString())
            .lt("starts_at", startOfTomorrow.toISOString()),
          supabase
            .from("appointments")
            .select(
              "id, starts_at, status, client:clients(name), professional:professionals(name), service:services(name)",
            )
            .eq("shop_id", shop.id)
            .in("status", [...EM_ABERTO])
            .gte("starts_at", now.toISOString())
            .lte("starts_at", threeHoursFromNow.toISOString())
            .order("starts_at", { ascending: true })
            .limit(8),
          // por cursor e fechado em agora (src/lib/inicio-periodo.ts)
          lerAtendimentosDoPeriodo(shop.id, periodStart, now),
          supabase
            .from("clients")
            .select("id", { count: "exact", head: true })
            .eq("shop_id", shop.id),
        ]);

        if (cancelled) return;

        if (todayAppts.error) throw new Error("Erro ao carregar dados de hoje");
        if (nextAppts.error) throw new Error("Erro ao carregar próximos agendamentos");
        if (clients.error) throw new Error("Erro ao carregar clientes");

        const todayList = todayAppts.data || [];

        const todayRevenue = todayList
          .filter((a) => a.status === "completed")
          .reduce((sum, a) => sum + Number(a.price ?? 0), 0);

        const noShowRate = taxaDeFaltas(periodList);

        // por dia DA LOJA, com todos os dias do período (o dia vazio aparece)
        const dailyRevenue = faturamentoPorDia(periodList, primeiroDia, hoje);

        // trocou de loja enquanto lia: a resposta é da anterior, descarta
        if (cancelled) return;
        setStatsCarregados({
          loja: shop.id,
          periodo: period,
          todayCount: todayList.length,
          todayRevenue,
          clientsCount: clients.count ?? 0,
          noShowRate,
          dailyRevenue,
          nextAppointments: (nextAppts.data ?? []) as unknown as UpcomingAppointment[],
        });
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : "Erro desconhecido";
        if (!cancelled) {
          setError(message);
          toast.error("Falha ao carregar indicadores: " + message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop, loadingShop, period, tentativa]);

  if (!loadingShop && !shop) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl md:text-3xl font-bold">Bem-vindo!</h1>
        <p className="text-muted-foreground">
          Para começar, cadastre sua empresa em{" "}
          {/* Link do roteador: o <a href> recarregava a página inteira (PLANO-BRIZU 2.3c) */}
          <Link to="/admin/configuracoes" className="text-primary underline">
            Configurações
          </Link>
          .
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12 animate-in fade-in slide-in-from-bottom-4">
      {/* Header Orientado a Resolução */}
      <AvisoDeProntidao shopId={shop?.id} />

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">O que vamos resolver hoje?</h1>
          <p className="text-muted-foreground mt-1">
            Olá, {user?.email?.split("@")[0]}. Aqui está o pulso da sua empresa agora.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            asChild
            className="bg-gold hover:bg-gold/90 text-gold-foreground shadow-lg shadow-gold/20"
          >
            <Link to="/admin/hoje">
              <Play className="h-4 w-4 mr-2" /> Iniciar Operação
            </Link>
          </Button>
        </div>
      </div>

      <QuickAccess />

      {/* Grid Principal: "O que importa agora" */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {/* Próximos Agendamentos / Fila */}
        <Card className="lg:col-span-2 border-gold/5 overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between pb-2 border-b border-border/50 bg-muted/20">
            <div className="space-y-1">
              <CardTitle className="text-sm font-bold text-muted-foreground flex items-center gap-2">
                <Clock className="h-4 w-4 text-gold-ink" /> Próximos na Agenda
              </CardTitle>
              <CardDescription>Próximas 3 horas de operação</CardDescription>
            </div>
            <Button variant="ghost" size="sm" asChild className="text-xs">
              <Link to="/admin/hoje">
                Ver tudo <ChevronRight className="h-3 w-3 ml-1" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {lendo ? (
              <div className="p-6 space-y-4">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : error ? (
              <div className="p-8 text-center space-y-3" role="alert">
                <AlertCircle className="h-8 w-8 text-destructive mx-auto" />
                <p className="text-sm text-muted-foreground">{error}</p>
                <Button variant="outline" size="sm" onClick={() => setTentativa((t) => t + 1)}>
                  Tentar de novo
                </Button>
              </div>
            ) : !stats || stats.nextAppointments.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <CalendarDays className="h-12 w-12 text-muted-foreground mx-auto opacity-10" />
                <p className="text-sm text-muted-foreground">
                  Nenhum agendamento para as próximas horas.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border/50">
                {stats.nextAppointments.map((appointment) => (
                  <div
                    key={appointment.id}
                    className="p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {formatTimeBR(appointment.starts_at)},{" "}
                        {appointment.client?.name ?? "Cliente"}
                      </p>
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        {appointment.service?.name ?? "Serviço"},{" "}
                        {appointment.professional?.name ?? "Profissional a definir"}
                      </p>
                    </div>
                    <Badge variant={appointment.status === "confirmed" ? "secondary" : "outline"}>
                      {appointment.status === "confirmed" ? "Confirmado" : "Pendente"}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Status das Integrações (Health) */}
        <Card className="border-gold/5">
          <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
            <CardTitle className="text-sm font-bold text-muted-foreground flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-status-sucesso-fg" /> Saúde do Sistema
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6 space-y-4">
            <IntegrationHealthItem
              icon={<MessageSquare className="h-4 w-4" />}
              label="WhatsApp"
              status={
                integrationHealth.isError
                  ? "ERROR"
                  : (integrationHealth.data?.whatsapp.status ?? "NOT_AVAILABLE")
              }
              detail={
                integrationHealth.isPending
                  ? "Verificando conexão…"
                  : (integrationHealth.data?.whatsapp.detail ?? "Falha ao verificar")
              }
            />
            <IntegrationHealthItem
              icon={<CalendarDays className="h-4 w-4" />}
              label="Google Agenda"
              status={
                integrationHealth.isError
                  ? "ERROR"
                  : (integrationHealth.data?.googleCalendar.status ?? "NOT_AVAILABLE")
              }
              detail={
                integrationHealth.isPending
                  ? "Verificando conexões…"
                  : (integrationHealth.data?.googleCalendar.detail ?? "Falha ao verificar")
              }
            />
            <IntegrationHealthItem
              icon={<DollarSign className="h-4 w-4" />}
              label="Pagamentos"
              status={
                integrationHealth.isError
                  ? "ERROR"
                  : (integrationHealth.data?.payments.status ?? "NOT_AVAILABLE")
              }
              detail={
                integrationHealth.isPending
                  ? "Verificando provedor…"
                  : (integrationHealth.data?.payments.detail ?? "Falha ao verificar")
              }
            />
            <Button
              variant="outline"
              size="sm"
              className="w-full mt-2 text-xs tracking-tighter"
              asChild
            >
              <Link to="/admin/configuracoes/integracoes">Central de Integrações</Link>
            </Button>
          </CardContent>
        </Card>

        {/* Caixa e Financeiro Rápido */}
        <Card className="border-gold/5 bg-gold/5">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold text-muted-foreground flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-gold-ink" /> Caixa do Dia
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-baseline">
              <span className="text-3xl font-black tracking-tighter">
                {indicador((s) => formatMoney(s.todayRevenue))}
              </span>
            </div>
            <p className="text-xs text-muted-foreground italic">
              Considerando apenas atendimentos finalizados.
            </p>
            <Button className="w-full bg-primary text-primary-foreground" asChild>
              <Link to="/admin/caixa">Gerenciar Caixa</Link>
            </Button>
          </CardContent>
        </Card>

        {/* Período dos indicadores (F14a): vale para faltas, faturamento e sinal */}
        <div className="lg:col-span-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">Indicadores dos últimos {period} dias</h2>
          <SeletorDePeriodo valor={period} onMudar={setPeriod} />
        </div>

        <FaturamentoDoPeriodo
          // `stats` só existe com o período atual: trocou e a leitura nova
          // ainda não chegou, é esqueleto, nunca os dias do período anterior
          dias={stats?.dailyRevenue ?? null}
          periodo={period}
          carregando={lendo}
          erro={error}
          onTentar={() => setTentativa((t) => t + 1)}
        />

        {/* KPIs de Retenção e Inteligência */}
        <Card className="border-gold/5 overflow-hidden">
          <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
            <CardTitle className="text-sm font-bold text-muted-foreground flex items-center gap-2">
              <Brain className="h-4 w-4 text-gold-ink" /> Clientes e faltas
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6 space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground font-bold">Faltas no período</p>
                <p className="text-xl font-bold text-status-faltou-fg">
                  {indicador((s) => `${s.noShowRate.toFixed(1).replace(".", ",")}%`)}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground font-bold">Clientes cadastrados</p>
                <p className="text-xl font-bold">{indicador((s) => String(s.clientsCount))}</p>
              </div>
            </div>
            <div className="p-3 bg-muted/50 rounded-lg border border-border/50">
              <p className="text-xs text-muted-foreground italic">
                Indicadores calculados somente com os dados reais do período selecionado.
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Sinal via Pix recebido e faltas (só a dona principal: RLS dos recebimentos) */}
        {shop?.id && user?.id ? (
          <SinalEFaltas shopId={shop.id} userId={user.id} dias={period} />
        ) : null}
      </div>

      {/* Public Link Card - Refined */}
      <Card className="p-6 border-gold/10 bg-gradient-to-br from-card to-muted/20">
        <div className="flex flex-col md:flex-row items-center gap-6">
          <div className="flex-1 space-y-2">
            <h2 className="text-xl font-bold">Vitrine Digital & Agendamento</h2>
            <p className="text-sm text-muted-foreground">
              Seu link exclusivo para clientes agendarem direto pelo WhatsApp ou Instagram.
            </p>
          </div>
          {/* largura mínima só do md para cima: a 390 px sobravam ~310 px úteis (PLANO-BRIZU 2.3e) */}
          <div className="w-full min-w-0 md:w-auto md:min-w-[300px]">
            {shop?.slug ? (
              <PublicBookingLink
                slug={shop.slug}
                shopName={shop.name ?? undefined}
                publicado={shop.marketplace_visible === true && shop.plan_status === "active"}
              />
            ) : (
              <Skeleton className="h-10 w-full" />
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}

function IntegrationHealthItem({
  icon,
  label,
  status,
  detail,
}: {
  icon: React.ReactNode;
  label: string;
  status: BackendAvailability;
  detail: string;
}) {
  // F27 (B3 §1.1): a situação vai em selo COM TEXTO, nunca só na cor; o
  // código interno (CONNECTED, DEGRADED...) nunca aparece na tela
  const statusConfig: Record<string, { color: string; selo: string; texto: string }> = {
    CONNECTED: {
      color: "bg-status-sucesso-bg border-status-sucesso/20 text-status-sucesso-fg",
      selo: "bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/30",
      texto: "Conectado",
    },
    DEGRADED: {
      color: "bg-status-aviso-bg border-status-aviso/20 text-status-aviso-fg",
      selo: "bg-status-aviso-bg text-status-aviso-fg border-status-aviso/30",
      texto: "Instável",
    },
    ERROR: {
      color: "bg-status-erro-bg border-status-erro/20 text-status-erro-fg",
      selo: "bg-status-erro-bg text-status-erro-fg border-status-erro/30",
      texto: "Erro",
    },
    ACTION_REQUIRED: {
      color: "bg-status-aviso-bg border-status-aviso/20 text-status-aviso-fg",
      selo: "bg-status-aviso-bg text-status-aviso-fg border-status-aviso/30",
      texto: "Ação necessária",
    },
    NOT_CONFIGURED: {
      color: "bg-muted border-border text-muted-foreground",
      selo: "bg-muted text-muted-foreground border-border",
      texto: "Não configurado",
    },
  };

  const config = statusConfig[status] || statusConfig.NOT_CONFIGURED;

  return (
    <div className="flex items-center gap-3">
      <div className={cn("p-2 rounded-lg border", config.color)} aria-hidden="true">
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-xs font-bold leading-none">{label}</p>
        <p className="text-xs text-muted-foreground truncate mt-1">{detail}</p>
      </div>
      <span
        className={cn(
          "shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold",
          config.selo,
        )}
        data-testid="saude-selo"
      >
        {config.texto}
      </span>
    </div>
  );
}

/**
 * AVISO DE PRONTIDÃO — o dono precisa saber o que falta para receber agendamento.
 *
 * Por que existe (GOAL-NEXT-01 · §10.2.1): "o dono chega ao primeiro agendamento
 * lendo só o que a tela mostra". Medido em produção: três barbearias tinham
 * serviço ativo, profissional ativo e horário aberto, e continuavam fora da
 * projeção pública porque o vínculo `professional_services` estava zerado. A
 * tela dizia "Salvo" em cada cadastro e nunca dizia o que ainda faltava — a
 * única pista era o link público responder "não está recebendo agendamentos".
 *
 * A autoridade é a RPC `shop_ready_for_bookings`, a mesma que decide a projeção
 * pública. Aqui ela é só traduzida para ações.
 */
const MOTIVOS: Record<string, { texto: string; para: string; acao: string }> = {
  business_not_configured: {
    texto: "Faltam dados do negócio (nome com 2+ letras)",
    para: "/admin/configuracoes",
    acao: "Completar dados",
  },
  no_location: {
    texto: "Endereço ou cidade não informados",
    para: "/admin/configuracoes",
    acao: "Informar endereço",
  },
  plan_not_active: {
    texto: "O plano da conta não está ativo",
    para: "/admin/assinaturas",
    acao: "Ver plano",
  },
  bookings_disabled: {
    texto: "Agendamento online está desligado",
    para: "/admin/configuracoes",
    acao: "Ligar agendamento",
  },
  invalid_slug: {
    texto: "O endereço público (link) está inválido",
    para: "/admin/configuracoes",
    acao: "Corrigir link",
  },
  no_public_active_service: {
    texto: "Nenhum serviço ativo e visível no link público",
    para: "/admin/servicos",
    acao: "Cadastrar serviço",
  },
  no_active_professional: {
    texto: "Nenhum profissional ativo cadastrado",
    para: "/admin/profissionais",
    acao: "Cadastrar profissional",
  },
  no_bookable_service_professional: {
    texto: "Serviço sem profissional vinculado: é isto que deixa a loja fora do link",
    para: "/admin/profissionais",
    acao: "Vincular serviço ao profissional",
  },
  no_valid_schedule: {
    texto: "Nenhum dia de atendimento aberto nos horários",
    para: "/admin/configuracoes",
    acao: "Abrir horários",
  },
};

function AvisoDeProntidao({ shopId }: { shopId: string | undefined }) {
  const prontidao = useQuery({
    queryKey: ["shop-readiness", shopId],
    enabled: !!shopId,
    queryFn: async () => {
      /*
       * `barber_onboarding_readiness`, NÃO `shop_ready_for_bookings`.
       *
       * As duas devolvem (ready, missing), mas só esta tem GRANT para
       * `authenticated` — conferido em pg_proc.proacl:
       *
       *   shop_ready_for_bookings .... postgres, service_role   (SEM authenticated)
       *   barber_onboarding_readiness  postgres, authenticated
       *
       * A primeira versão deste componente chamava a errada: o RPC devolvia
       * erro de permissão, o `isError` escondia o banner, e o painel continuava
       * sem dizer nada ao dono — exatamente o defeito que este aviso existe
       * para corrigir. Só apareceu porque fui olhar a tela depois do deploy.
       *
       * Esta é SECURITY DEFINER, exige `owner_id = auth.uid()` e
       * `business_type = 'barbearia'`, e delega a checagem canônica para
       * shop_ready_for_bookings — então o diagnóstico é o mesmo.
       */
      const { data, error } = await supabase.rpc(
        "barber_onboarding_readiness" as never,
        {
          _shop_id: shopId,
        } as never,
      );
      if (error) throw error;
      const linha = Array.isArray(data) ? data[0] : data;
      return (linha ?? { ready: true, missing: [] }) as { ready: boolean; missing: string[] };
    },
    refetchInterval: 60_000,
  });

  if (!shopId) return null;
  // sem a conferência, o dono não pode achar que a página está no ar só porque
  // nada apareceu (PLANO-BRIZU 2.3b)
  if (prontidao.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir se a sua empresa já recebe agendamentos online."
        onTentar={() => void prontidao.refetch()}
        tentando={prontidao.isFetching}
      />
    );
  }
  const dados = prontidao.data;
  if (!dados || dados.ready) return null;

  const faltas = (dados.missing ?? []).map(
    (m) => MOTIVOS[m] ?? { texto: m, para: "/admin", acao: "Abrir" },
  );
  if (faltas.length === 0) return null;

  return (
    <Card className="border-status-aviso/40 bg-status-aviso/5">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <AlertTriangle className="h-5 w-5 text-status-aviso-fg" aria-hidden="true" />
          Sua empresa ainda não aparece para agendamento online
        </CardTitle>
        <CardDescription>
          Falta {faltas.length === 1 ? "1 item" : `${faltas.length} itens`}. Enquanto isso, o link
          público responde “ainda não está recebendo agendamentos”.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {faltas.map((falta) => (
          <div
            key={falta.texto}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background/70 px-3 py-2 text-sm"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-status-aviso-fg" aria-hidden="true" />
              {falta.texto}
            </span>
            <Button asChild size="sm" variant="outline">
              <Link to={falta.para}>
                {falta.acao}
                <ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-primary">{icon}</div>
      </div>
      <div className="mt-2 text-2xl font-bold">{value}</div>
    </Card>
  );
}

function QuickAccess() {
  const { user } = useAuth();
  const { favs, reorder } = useFavorites(user?.id);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  // favoritos são da PESSOA (todas as lojas): mostra só os que a trava deixa abrir no
  // contexto ativo, como o menu. Os outros continuam guardados para o contexto em que valem.
  const { roles, loading: carregandoPapeis } = useRoles();
  const { active: contextoAtivo, loading: carregandoContextos } = useUserContexts();
  const papeis = getContextualAdminRoles(roles as AppRoleStr[], contextoAtivo);

  const items = favs
    .map((to) => ({ to, leaf: findLeaf(to) }))
    .filter((x): x is { to: string; leaf: NonNullable<ReturnType<typeof findLeaf>> } => !!x.leaf)
    .filter((x) => podeAbrirRotaAdmin(papeis, x.to));

  // Drop stale favorites that no longer exist (só os que sumiram do menu; um favorito que
  // este contexto não abre NÃO é apagado: ele vale em outra loja)
  useEffect(() => {
    const valid = favs.filter((to) => findLeaf(to));
    if (valid.length !== favs.length) reorder(valid);
  }, [favs, reorder]);

  if (carregandoPapeis || carregandoContextos) return null;

  if (items.length === 0) {
    return (
      <Card className="p-5 border-dashed">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Star className="h-4 w-4" />
          <span>
            {favs.some((to) => findLeaf(to))
              ? "Seus favoritos são de telas que você não abre nesta loja. Eles continuam salvos para a loja em que valem."
              : "Nenhum favorito ainda. Passe o mouse sobre um item do menu lateral e clique na ⭐ para fixá-lo aqui no seu Acesso Rápido."}
          </span>
        </div>
      </Card>
    );
  }

  const handleDrop = (toIdx: number) => {
    if (dragIdx === null || dragIdx === toIdx) {
      setDragIdx(null);
      setOverIdx(null);
      return;
    }
    // os índices são da lista EXIBIDA (filtrada); os favoritos escondidos neste contexto
    // ficam parados no lugar, sem perder nem embaralhar
    reorder(
      reordenarFavoritosVisiveis(
        favs,
        items.map((x) => x.to),
        dragIdx,
        toIdx,
      ),
    );
    setDragIdx(null);
    setOverIdx(null);
  };

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Star className="h-4 w-4 fill-nivel-ouro text-nivel-ouro-contorno" />
          <h2 className="text-sm font-semibold">Acesso rápido</h2>
        </div>
        <span className="text-xs text-muted-foreground">
          Arraste para reordenar, sincronizado em todos os dispositivos
        </span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
        {items.map(({ to, leaf }, idx) => {
          const Icon = leaf.icon;
          const over = overIdx === idx && dragIdx !== null && dragIdx !== idx;
          return (
            <div
              key={to}
              draggable
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => {
                e.preventDefault();
                setOverIdx(idx);
              }}
              onDragLeave={() => setOverIdx((c) => (c === idx ? null : c))}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(idx);
              }}
              onDragEnd={() => {
                setDragIdx(null);
                setOverIdx(null);
              }}
              className={[
                "group relative rounded-md border border-border bg-card transition",
                over ? "border-primary ring-2 ring-primary/30" : "hover:border-primary/50",
                dragIdx === idx ? "opacity-40" : "",
              ].join(" ")}
            >
              <Link to={to} className="flex flex-col items-center gap-1.5 px-2 py-3 text-center">
                <Icon className="h-5 w-5 text-primary" />
                <span className="text-xs font-medium leading-tight line-clamp-2">{leaf.label}</span>
              </Link>
              <GripVertical className="absolute top-1 right-1 h-3 w-3 text-muted-foreground/40 opacity-0 group-hover:opacity-100 pointer-events-none" />
            </div>
          );
        })}
      </div>
    </Card>
  );
}
