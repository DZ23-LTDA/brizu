import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import {
  CalendarDays,
  DollarSign,
  GripVertical,
  Star,
  MessageSquare,
  ShieldCheck,
  Brain,
  Play,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/comum/format";
import { cn } from "@/lib/utils";
import { useFavorites } from "@/components/admin-nav-state";
import { findLeaf, reordenarFavoritosVisiveis } from "@/components/admin-nav-items";
import { useRoles } from "@/hooks/use-role";
import { useUserContexts } from "@/hooks/use-contexts";
import { MedicaoDeRetorno } from "@/components/admin/medicao-de-retorno";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { getContextualAdminRoles, podeAbrirRotaAdmin } from "@/lib/plataforma/rbac-matrix";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { AvisoDeProntidao } from "@/components/admin/aviso-de-prontidao";
import { ComecePorAqui } from "@/components/admin/comece-por-aqui";
import { ConfirmarRamo } from "@/components/admin/confirmar-ramo";
import { PublicBookingLink } from "@/components/shop/public-booking-link";
import { type BackendAvailability } from "@/lib/contracts/backend-contract";
import { getDashboardIntegrationHealth } from "@/lib/plataforma/dashboard-health.functions";
import { SinalEFaltas } from "@/components/admin/sinal-e-faltas";
import { FaturamentoDoPeriodo } from "@/components/admin/faturamento-do-periodo";
import { faturamentoPorDia } from "@/lib/financeiro/faturamento-diario";
import { receitaConcluida } from "@/lib/loja/inicio-hoje";
import { primeiroNome, saudacao } from "@/lib/conta/saudacao";
import {
  janelaDoPeriodo,
  lerAtendimentosDoPeriodo,
  opcoesDoPeriodoPara,
  taxaDeFaltas,
} from "@/lib/loja/inicio-periodo";
import { HojeNoInicio } from "@/components/admin/hoje-no-inicio";
import { useAtendimentosDeHoje } from "@/hooks/use-atendimentos-de-hoje";
import { SeletorDePeriodo, type Periodo } from "@/components/admin/seletor-de-periodo";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** Quanto o resto do Início espera o bloco Hoje antes de aparecer mesmo assim. */
const ESPERA_MAXIMA_DO_HOJE_MS = 4000;

export const Route = createFileRoute("/_authenticated/admin/")({
  component: AdminDashboard,
});

function AdminDashboard() {
  const doRamo = useTextoDoRamo();
  const { user } = useAuth();
  // PH-08: o nome do perfil (ou do cadastro); sem nome, "Olá!", nunca o e-mail
  const nomeDoPerfil = useQuery({
    queryKey: ["perfil-nome", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user!.id)
        .maybeSingle();
      if (error) throw error;
      return data?.full_name ?? null;
    },
  });
  // nome em branco no perfil conta como sem nome: vale o do cadastro (P2 do Codex)
  const nomeParaSaudar = primeiroNome(nomeDoPerfil.data)
    ? nomeDoPerfil.data
    : ((user?.user_metadata?.full_name as string | undefined) ?? null);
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
    clientsCount: number;
    noShowRate: number;
    /** null para quem não gerencia a loja: a recepção não recebe o faturamento do período */
    dailyRevenue: Array<{ date: string; amount: number }> | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<Periodo>(30);
  const { contexts, loading: carregandoContextos } = useUserContexts();
  // faturamento do período só para a gestão (R24: a recepção vê o valor do dia, no Caixa do dia)
  const veFaturamento = opcoesDoPeriodoPara(contexts, shop?.id).comValores;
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

  // hoje tem leitura própria: trocar o período não recarrega o bloco Hoje
  const blocoDeHoje = useAtendimentosDeHoje(shop?.id, user?.id, relogioDaLoja(shop));
  const caixaDeHoje = blocoDeHoje.linhas ? receitaConcluida(blocoDeHoje.linhas) : null;
  // o resto da página espera o bloco Hoje (CLS), mas não para sempre: uma leitura pendurada
  // não pode esconder o Acesso rápido, a Saúde do sistema e os indicadores
  const [hojeDemorou, setHojeDemorou] = useState(false);
  useEffect(() => {
    if (!blocoDeHoje.carregando) {
      setHojeDemorou(false);
      return;
    }
    const espera = setTimeout(() => setHojeDemorou(true), ESPERA_MAXIMA_DO_HOJE_MS);
    return () => clearTimeout(espera);
  }, [blocoDeHoje.carregando]);
  const aguardaHoje = blocoDeHoje.carregando && !hojeDemorou;

  useEffect(() => {
    if (loadingShop || carregandoContextos) return;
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
        const {
          hoje,
          primeiroDia,
          desde: periodStart,
        } = janelaDoPeriodo(period, shop.timezone, now);

        const [periodList, clients] = await Promise.all([
          // por cursor e fechado em agora (src/lib/loja/inicio-periodo.ts)
          lerAtendimentosDoPeriodo(shop.id, periodStart, now, undefined, {
            comValores: veFaturamento,
          }),
          supabase
            .from("clients")
            .select("id", { count: "exact", head: true })
            .eq("shop_id", shop.id),
        ]);

        if (cancelled) return;

        if (clients.error) throw new Error(doRamo("Erro ao carregar clientes"));

        const noShowRate = taxaDeFaltas(periodList);

        // por dia DA LOJA, com todos os dias do período (o dia vazio aparece)
        const dailyRevenue = veFaturamento
          ? faturamentoPorDia(periodList, primeiroDia, hoje, shop.timezone)
          : null;

        // trocou de loja enquanto lia: a resposta é da anterior, descarta
        if (cancelled) return;
        setStatsCarregados({
          loja: shop.id,
          periodo: period,
          clientsCount: clients.count ?? 0,
          noShowRate,
          dailyRevenue,
        });
      } catch (e: unknown) {
        const message = mensagemDeErroParaTela(
          e,
          "Falha ao carregar os indicadores. Tente de novo.",
        );
        if (!cancelled) {
          setError(message);
          toast.error(message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop, loadingShop, carregandoContextos, veFaturamento, period, tentativa, doRamo]);

  if (!loadingShop && !shop) {
    return (
      <div className="space-y-4">
        <h1 className="titulo-tela">Bem-vindo!</h1>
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
      <AvisoDeProntidao
        shopId={shop?.id}
        fuso={relogioDaLoja(shop)}
        slug={shop?.slug}
        nome={shop?.name ?? undefined}
        publicado={shop?.marketplace_visible === true}
      />
      <ConfirmarRamo shopId={shop?.id} />

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="titulo-tela">O que vamos resolver hoje?</h1>
          <p className="text-muted-foreground mt-1">
            {saudacao(nomeParaSaudar)} Aqui está o pulso da sua empresa agora.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            asChild
            className="bg-gold hover:bg-gold/90 text-gold-foreground shadow-lg shadow-gold/20"
          >
            <Link to="/admin/hoje">
              <Play className="h-4 w-4 mr-2" /> Iniciar operação
            </Link>
          </Button>
        </div>
      </div>

      <HojeNoInicio {...blocoDeHoje} />

      {/* o que fica abaixo de "Hoje" só entra depois que ele carregou: a lista cresce de um esqueleto
          de 176 px para o tamanho real do dia e empurrava toda a página (CLS 0,5 a 390 px); o que
          aparece depois não desloca nada */}
      {aguardaHoje ? null : (
        <>
          {/* só a dona principal, e depois do AvisoDeProntidao: o que impede agendar vem antes */}
          {shop && user?.id === shop.owner_id && <ComecePorAqui loja={shop} />}

          <QuickAccess />

          {/* Grid Principal: "O que importa agora" */}
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            <div className="grid gap-6 md:col-span-2 md:grid-cols-2 lg:col-span-3">
              {/* Status das Integrações (Health) */}
              <Card className="border-gold/5">
                <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
                  <CardTitle className="titulo-cartao flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-status-sucesso-fg" /> Saúde do sistema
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
                  <Button variant="outline" size="sm" className="w-full mt-2 text-xs" asChild>
                    <Link to="/admin/configuracoes/integracoes">Central de Integrações</Link>
                  </Button>
                </CardContent>
              </Card>

              {/* Caixa e Financeiro Rápido */}
              <Card className="border-gold/5 bg-gold/5">
                <CardHeader className="pb-2">
                  <CardTitle className="titulo-cartao flex items-center gap-2">
                    <DollarSign className="h-4 w-4 text-gold-ink" /> Caixa do dia
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-baseline">
                    <span className="text-3xl font-bold tabular-nums">
                      {caixaDeHoje !== null
                        ? formatMoney(caixaDeHoje)
                        : blocoDeHoje.erro
                          ? "—"
                          : "..."}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground italic">
                    Considerando apenas atendimentos finalizados.
                  </p>
                  <Button className="w-full bg-primary text-primary-foreground" asChild>
                    <Link to="/admin/caixa">Gerenciar caixa</Link>
                  </Button>
                </CardContent>
              </Card>
            </div>

            {/* Período dos indicadores (F14a): vale para faltas, faturamento e sinal */}
            <div className="lg:col-span-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="titulo-subsecao">Indicadores dos últimos {period} dias</h2>
              <SeletorDePeriodo valor={period} onMudar={setPeriod} />
            </div>

            {veFaturamento ? (
              <FaturamentoDoPeriodo
                // `stats` só existe com o período atual: trocou e a leitura nova
                // ainda não chegou, é esqueleto, nunca os dias do período anterior
                dias={stats?.dailyRevenue ?? null}
                periodo={period}
                carregando={lendo}
                erro={error}
                onTentar={() => setTentativa((t) => t + 1)}
              />
            ) : null}

            {/* KPIs de Retenção e Inteligência */}
            <Card className="border-gold/5 overflow-hidden">
              <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
                <CardTitle className="titulo-cartao flex items-center gap-2">
                  <Brain className="h-4 w-4 text-gold-ink" />
                  {doRamo(" Clientes e faltas")}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-6 space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-bold">Faltas no período</p>
                    <p className="text-xl font-bold text-status-faltou-fg">
                      {indicador((s) => `${s.noShowRate.toFixed(1).replace(".", ",")}%`)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Faltas sobre concluídos + faltas. Cancelados e pendentes não contam.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-bold">
                      {doRamo("Clientes cadastrados")}
                    </p>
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
              <SinalEFaltas shopId={shop.id} fuso={shop.timezone} userId={user.id} dias={period} />
            ) : null}
          </div>

          {shop?.id && gerenciaALoja(contexts, shop.id) ? (
            <MedicaoDeRetorno shopId={shop.id} dias={period} />
          ) : null}

          {/* Public Link Card - Refined */}
          <Card className="p-6 border-gold/10 bg-gradient-to-br from-card to-muted/20">
            <div className="flex flex-col md:flex-row items-center gap-6">
              <div className="flex-1 space-y-2">
                <h2 id="titulo-da-vitrine" className="titulo-cartao">
                  Vitrine digital e agendamento
                </h2>
                <p className="text-sm text-muted-foreground">
                  {doRamo(
                    "Seu link exclusivo para clientes agendarem direto pelo WhatsApp ou Instagram.",
                  )}
                </p>
              </div>
              {/* largura mínima só do md para cima: a 390 px sobravam ~310 px úteis (PLANO-BRIZU 2.3e) */}
              <div className="w-full min-w-0 md:w-auto md:min-w-[300px]">
                {shop?.slug ? (
                  <PublicBookingLink
                    rotuladoPor="titulo-da-vitrine"
                    slug={shop.slug}
                    shopName={shop.name ?? undefined}
                    publicado={shop.marketplace_visible === true}
                  />
                ) : (
                  <Skeleton className="h-10 w-full" />
                )}
              </div>
            </div>
          </Card>
        </>
      )}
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
        <p className="text-xs text-muted-foreground break-words mt-1">{detail}</p>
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

function QuickAccess() {
  const doRamo = useTextoDoRamo();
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
          <Star className="h-4 w-4 shrink-0" />
          <span>
            {favs.some((to) => findLeaf(to))
              ? "Seus favoritos são de telas que você não abre neste estabelecimento. Eles continuam salvos para o estabelecimento em que valem."
              : "Nenhum favorito ainda. No menu, marque a estrela ao lado de um item para fixá-lo aqui no seu Acesso rápido."}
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
          <h2 className="titulo-cartao">Acesso rápido</h2>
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
                <span className="text-xs font-medium leading-tight line-clamp-2">
                  {doRamo(leaf.label)}
                </span>
              </Link>
              <GripVertical className="absolute top-1 right-1 h-3 w-3 text-muted-foreground/40 opacity-0 group-hover:opacity-100 pointer-events-none" />
            </div>
          );
        })}
      </div>
    </Card>
  );
}
