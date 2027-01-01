// Sofia Concierge — Conversation Quality Dashboard (PR-017 + PR-018).
//
// Read-only operational view of conversation quality metrics. PR-018 wires
// the dashboard to the persisted `sofia_quality_events` table via the
// `getSofiaQualityDashboard` server function (super_admin gated). Renders an
// empty/fallback state when no data has been collected yet.
//
// Safety:
//   - Aggregated metrics only — no PII fields are read or rendered.
//   - Protected by the existing `/platform` super_admin gate.

import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  getSofiaQualityDashboard,
  type SofiaQualityDashboard,
  type QualityBand,
} from "@/lib/sofia/sofia-quality-dashboard.functions";
import { getSofiaConciergeStatus } from "@/lib/sofia/sofia-concierge-status.functions";
import { prazoEmPalavras } from "@/lib/lgpd/prazos-da-sofia";
import {
  getSofiaSalesDashboard,
  type SofiaSalesDashboard,
} from "@/lib/sofia/sofia-sales-dashboard.functions";
import {
  getSofiaOpportunityDashboard,
  type SofiaOpportunityDashboard,
} from "@/lib/sofia/sofia-opportunity-dashboard.functions";
import {
  getSofiaSalesEngineStatus,
  type SofiaSalesReadiness,
} from "@/lib/sofia/sofia-sales-status.functions";
import {
  getSofiaRelationshipDashboard,
  type SofiaRelationshipDashboard,
} from "@/lib/sofia/sofia-relationship-dashboard.functions";
import {
  getSofiaManagerSnapshot,
  type SofiaManagerSnapshot,
} from "@/lib/sofia/sofia-manager.functions";
import {
  getSofiaManagerTimeline,
  type ManagerTimeseries,
} from "@/lib/sofia/sofia-manager-timeline.functions";
import {
  getSofiaManagerTrendAnalysis,
  type SofiaManagerTrendAnalysis,
} from "@/lib/sofia/sofia-manager-trend.functions";
import {
  getSofiaManagerAlerts,
  type SofiaManagerAlertsResult,
} from "@/lib/sofia/sofia-manager-alerts.functions";
import {
  getSofiaShopHealthIndex,
  type SofiaShopHealthResult,
} from "@/lib/sofia/sofia-shop-health.functions";
import {
  rotulo,
  CHECAGEM,
  CONFERENCIA,
  FAIXA_DE_OPORTUNIDADE,
  FAIXA_DE_QUALIDADE,
  MODULO,
  MOMENTO,
  PRIORIDADE,
  RECORRENCIA,
  RISCO,
  SAUDE_DA_SOFIA,
  SEVERIDADE,
  SITUACAO_DA_OPORTUNIDADE,
  TENDENCIA,
  TRANSICAO,
  URGENCIA,
} from "@/lib/comum/rotulos";

export const Route = createFileRoute("/_authenticated/platform/sofia-qualidade")({
  component: SofiaQualityDashboardPage,
});

type MetricCardProps = {
  label: string;
  value: string;
  hint: string;
};

function MetricCard({ label, value, hint }: MetricCardProps) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  );
}

function dominantBand(d: SofiaQualityDashboard["band_distribution"]): QualityBand | null {
  const entries = Object.entries(d) as Array<[QualityBand, number]>;
  let best: [QualityBand, number] | null = null;
  for (const e of entries) {
    if (e[1] <= 0) continue;
    if (!best || e[1] > best[1]) best = e;
  }
  return best ? best[0] : null;
}

function fmtNum(n: number, suffix = ""): string {
  if (!Number.isFinite(n)) return "—";
  return `${n}${suffix}`;
}

function SofiaQualityDashboardPage() {
  const fetcher = useServerFn(getSofiaQualityDashboard);
  const statusFetcher = useServerFn(getSofiaConciergeStatus);
  const salesFetcher = useServerFn(getSofiaSalesDashboard);
  const { data, isLoading, error } = useQuery({
    queryKey: ["sofia-quality-dashboard", 14],
    queryFn: () => fetcher({ data: { windowDays: 14 } }),
    staleTime: 60_000,
  });
  const { data: status } = useQuery({
    queryKey: ["sofia-concierge-status"],
    queryFn: () => statusFetcher({}),
    staleTime: 60_000,
  });
  const { data: sales } = useQuery<SofiaSalesDashboard>({
    queryKey: ["sofia-sales-dashboard"],
    queryFn: () => salesFetcher({}),
    staleTime: 60_000,
  });
  const opportunitiesFetcher = useServerFn(getSofiaOpportunityDashboard);
  const { data: opportunities } = useQuery<SofiaOpportunityDashboard>({
    queryKey: ["sofia-opportunity-dashboard"],
    queryFn: () => opportunitiesFetcher({}),
    staleTime: 60_000,
  });
  const salesEngineFetcher = useServerFn(getSofiaSalesEngineStatus);
  const { data: salesEngine } = useQuery<SofiaSalesReadiness>({
    queryKey: ["sofia-sales-engine-status"],
    queryFn: () => salesEngineFetcher({}),
    staleTime: 60_000,
  });
  const relationshipFetcher = useServerFn(getSofiaRelationshipDashboard);
  const { data: relationship } = useQuery<SofiaRelationshipDashboard>({
    queryKey: ["sofia-relationship-dashboard"],
    queryFn: () => relationshipFetcher({}),
    staleTime: 60_000,
  });
  const managerFetcher = useServerFn(getSofiaManagerSnapshot);
  const { data: manager } = useQuery<SofiaManagerSnapshot>({
    queryKey: ["sofia-manager-snapshot"],
    queryFn: () => managerFetcher({}),
    staleTime: 60_000,
  });
  const trendFetcher = useServerFn(getSofiaManagerTrendAnalysis);
  const { data: trend } = useQuery<SofiaManagerTrendAnalysis>({
    queryKey: ["sofia-manager-trend", 30],
    queryFn: () => trendFetcher({ data: { windowDays: 30 } }),
    staleTime: 60_000,
  });
  const timelineFetcher = useServerFn(getSofiaManagerTimeline);
  const { data: timeline } = useQuery<ManagerTimeseries>({
    queryKey: ["sofia-manager-timeline", 30],
    queryFn: () => timelineFetcher({ data: { windowDays: 30 } }),
    staleTime: 60_000,
  });
  const alertsFetcher = useServerFn(getSofiaManagerAlerts);
  const { data: alerts } = useQuery<SofiaManagerAlertsResult>({
    queryKey: ["sofia-manager-alerts", 30],
    queryFn: () => alertsFetcher({ data: { windowDays: 30 } }),
    staleTime: 60_000,
  });
  const shopHealthFetcher = useServerFn(getSofiaShopHealthIndex);
  const { data: shopHealth } = useQuery<SofiaShopHealthResult>({
    queryKey: ["sofia-shop-health", 30],
    queryFn: () => shopHealthFetcher({ data: { windowDays: 30 } }),
    staleTime: 60_000,
  });

  const hasData = Boolean(data?.has_data);
  const onGroup = data?.by_group.find((g) => g.group === "guidance_on");
  const offGroup = data?.by_group.find((g) => g.group === "guidance_off");
  const band = data ? dominantBand(data.band_distribution) : null;

  return (
    <div className="space-y-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Sofia: qualidade da conversa</h1>
          <p className="text-sm text-muted-foreground">
            Métricas agregadas (janela {data?.window_days ?? 14} dias) dos eventos guardados em{" "}
            <code>sofia_quality_events</code>.
          </p>
        </div>
        <Badge variant="outline">PR-020 · Somente leitura</Badge>
      </header>

      {manager ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Gestão da Sofia:{" "}
              <span
                className={
                  manager.overall_status === "excellent" || manager.overall_status === "healthy"
                    ? "text-status-sucesso-fg"
                    : manager.overall_status === "attention"
                      ? "text-status-aviso-fg"
                      : manager.overall_status === "warning"
                        ? "text-status-faltou-fg"
                        : "text-status-erro-fg"
                }
              >
                {rotulo(SAUDE_DA_SOFIA, manager.overall_status)}
              </span>
            </CardTitle>
            <CardDescription>
              Versão {manager.manager_version} · Pontuação {manager.overall_score}/100 · Gerado em{" "}
              {new Date(manager.generated_at).toLocaleString()}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <MetricCard
                label="Alertas"
                value={String(manager.alerts_count)}
                hint="atendimento e desvio das previsões"
              />
              <MetricCard
                label="Revisões pendentes"
                value={String(manager.pending_reviews)}
                hint="Recomendações aguardando"
              />
              <MetricCard
                label="Recomendações"
                value={String(manager.recommendations_pending)}
                hint="situação: recomendada"
              />
              <MetricCard
                label="Relacionamento"
                value={`${manager.relationship_score}/100`}
                hint={rotulo(SAUDE_DA_SOFIA, manager.relationship_health.status)}
              />
              <MetricCard
                label="Vendas"
                value={`${manager.sales_score}/100`}
                hint={rotulo(SAUDE_DA_SOFIA, manager.sales_health.status)}
              />
              <MetricCard
                label="Atendimento"
                value={`${manager.concierge_health.score}/100`}
                hint={rotulo(SAUDE_DA_SOFIA, manager.concierge_health.status)}
              />
              <MetricCard
                label="IA"
                value={`${manager.ai_health.score}/100`}
                hint={rotulo(SAUDE_DA_SOFIA, manager.ai_health.status)}
              />
              <MetricCard
                label="Agendamento"
                value={`${manager.booking_health.score}/100`}
                hint={rotulo(SAUDE_DA_SOFIA, manager.booking_health.status)}
              />
              <MetricCard
                label="Conversa"
                value={`${manager.conversation_score}/100`}
                hint={rotulo(SAUDE_DA_SOFIA, manager.conversation_health.status)}
              />
              <MetricCard
                label="Memória rápida"
                value={`${manager.cache_health.score}/100`}
                hint={rotulo(SAUDE_DA_SOFIA, manager.cache_health.status)}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      {timeline ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Gestão da Sofia: linha do tempo (30 dias)</CardTitle>
            <CardDescription>
              {timeline.has_data
                ? `${timeline.total_snapshots} registros · tendência semanal ${rotulo(TENDENCIA, timeline.weekly_trend)} (${timeline.weekly_delta >= 0 ? "+" : ""}${timeline.weekly_delta})`
                : "Sem registros guardados no período. Ative SOFIA_MANAGER_SNAPSHOT_PERSISTENCE_ENABLED para começar a coletar histórico."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <MetricCard
                label="Pontuação média"
                value={fmtNum(timeline.avg_score)}
                hint="janela 30d"
              />
              <MetricCard
                label="Melhor pontuação"
                value={fmtNum(timeline.best_score)}
                hint="pico no período"
              />
              <MetricCard
                label="Pior pontuação"
                value={fmtNum(timeline.worst_score)}
                hint="mínimo no período"
              />
              <MetricCard
                label="Alertas (total)"
                value={fmtNum(timeline.alerts_total)}
                hint="somatório no período"
              />
            </div>
            {timeline.has_data ? (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Evolução diária (média) — últimos {timeline.daily.length} dia(s)
                </p>
                <div className="flex flex-wrap gap-1 text-xs">
                  {timeline.daily.slice(-14).map((p) => (
                    <Badge key={p.day} variant="outline">
                      {p.day.slice(5)}: {p.avg_score}
                    </Badge>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">Módulos em evolução</p>
                <div className="flex flex-wrap gap-1 text-xs">
                  {timeline.module_trends.map((m) => (
                    <Badge
                      key={m.module}
                      variant={
                        m.direction === "up"
                          ? "default"
                          : m.direction === "down"
                            ? "destructive"
                            : "outline"
                      }
                    >
                      {rotulo(MODULO, m.module)} {m.delta >= 0 ? "+" : ""}
                      {m.delta}
                    </Badge>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Média móvel 7d (últimos pontos):{" "}
                  {timeline.moving_avg_7d
                    .slice(-5)
                    .map((p) => `${p.day.slice(5)}=${p.avg_score}`)
                    .join(" · ")}
                </p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {trend ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Gestão da Sofia: tendências ({trend.window_days} dias)
            </CardTitle>
            <CardDescription>
              Direção: <strong>{rotulo(TENDENCIA, trend.trend_direction)}</strong> · variação{" "}
              {trend.score_delta >= 0 ? "+" : ""}
              {trend.score_delta} · força {trend.trend_strength}/100
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <MetricCard
                label="Pontuação atual"
                value={fmtNum(trend.current_score)}
                hint="média recente"
              />
              <MetricCard
                label="Pontuação anterior"
                value={fmtNum(trend.previous_score)}
                hint="meia-janela prévia"
              />
              <MetricCard label="Alertas" value={fmtNum(trend.alerts)} hint="total no período" />
              <MetricCard
                label="Transição"
                value={`${rotulo(SAUDE_DA_SOFIA, trend.status_transition.from)} → ${rotulo(SAUDE_DA_SOFIA, trend.status_transition.to)}`}
                hint={rotulo(TRANSICAO, trend.status_transition.kind)}
              />
            </div>
            {trend.degraded_modules.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Módulos em degradação</p>
                <div className="flex flex-wrap gap-1 text-xs">
                  {trend.degraded_modules.map((m) => (
                    <Badge key={m.module} variant="destructive">
                      {rotulo(MODULO, m.module)} {m.delta}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}
            {trend.improved_modules.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Módulos melhorando</p>
                <div className="flex flex-wrap gap-1 text-xs">
                  {trend.improved_modules.map((m) => (
                    <Badge key={m.module} variant="default">
                      {rotulo(MODULO, m.module)} +{m.delta}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}
            {trend.critical_modules.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Módulos críticos</p>
                <div className="flex flex-wrap gap-1 text-xs">
                  {trend.critical_modules.map((m) => (
                    <Badge key={m.module} variant="destructive">
                      {rotulo(MODULO, m.module)} ({m.current_avg})
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Recomendação: <strong>{trend.recommendation}</strong>
            </p>
          </CardContent>
        </Card>
      ) : null}

      {alerts ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Gestão da Sofia: alertas</CardTitle>
            <CardDescription>
              {alerts.aggregate.total} alerta(s) operacional(is) · gerado em{" "}
              {new Date(alerts.generated_at).toLocaleString()}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <MetricCard label="Total" value={String(alerts.aggregate.total)} hint="alertas" />
              <MetricCard
                label="Críticos"
                value={String(alerts.aggregate.by_severity.critical)}
                hint="gravidade crítica"
              />
              <MetricCard
                label="Avisos"
                value={String(alerts.aggregate.by_severity.warning)}
                hint="gravidade de aviso"
              />
              <MetricCard
                label="Informativos"
                value={String(alerts.aggregate.by_severity.info)}
                hint="gravidade informativa"
              />
            </div>
            {alerts.aggregate.total > 0 ? (
              <>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Distribuição por módulo</p>
                  <div className="flex flex-wrap gap-1 text-xs">
                    {Object.entries(alerts.aggregate.by_module)
                      .filter(([, n]) => n > 0)
                      .map(([m, n]) => (
                        <Badge key={m} variant="outline">
                          {rotulo(MODULO, m)}: {n}
                        </Badge>
                      ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Distribuição por severidade</p>
                  <div className="flex flex-wrap gap-1 text-xs">
                    {(["critical", "warning", "info"] as const).map((s) => (
                      <Badge
                        key={s}
                        variant={
                          s === "critical" ? "destructive" : s === "warning" ? "default" : "outline"
                        }
                      >
                        {rotulo(SEVERIDADE, s)}: {alerts.aggregate.by_severity[s]}
                      </Badge>
                    ))}
                  </div>
                </div>
                {alerts.aggregate.top_recommendations.length > 0 ? (
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">Top recomendações</p>
                    <ul className="space-y-1 text-xs">
                      {alerts.aggregate.top_recommendations.map((r) => (
                        <li key={r.recommendation}>
                          <strong>×{r.count}</strong> · {r.recommendation}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">Sem alertas no período.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {shopHealth ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Saúde do estabelecimento: {shopHealth.index.overall_index}/100{" "}
              <Badge
                variant={
                  shopHealth.index.overall_band === "critical" ||
                  shopHealth.index.overall_band === "warning"
                    ? "destructive"
                    : shopHealth.index.overall_band === "attention"
                      ? "default"
                      : "outline"
                }
              >
                {rotulo(SAUDE_DA_SOFIA, shopHealth.index.overall_band)}
              </Badge>
            </CardTitle>
            <CardDescription>
              Índice executivo agregado · janela {shopHealth.window_days}d · gerado em{" "}
              {new Date(shopHealth.index.generated_at).toLocaleString()}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <MetricCard
                label="Operacional"
                value={String(shopHealth.index.operational_score)}
                hint="atendimento, IA, agendamento e memória rápida"
              />
              <MetricCard
                label="Relacionamento"
                value={String(shopHealth.index.relationship_score)}
                hint="reaproveita a saúde do relacionamento"
              />
              <MetricCard
                label="Vendas"
                value={String(shopHealth.index.sales_score)}
                hint="confiança e oportunidades"
              />
              <MetricCard
                label="IA"
                value={String(shopHealth.index.ai_score)}
                hint="prontidão combinada"
              />
              <MetricCard
                label="Cliente"
                value={String(shopHealth.index.customer_score)}
                hint="relacionamento e conversa"
              />
              <MetricCard
                label="Agenda"
                value={String(shopHealth.index.booking_score)}
                hint="chaves do motor de vendas"
              />
              <MetricCard
                label="Alertas"
                value={String(shopHealth.index.alerts_score)}
                hint="penalidade por severidade"
              />
              <MetricCard
                label="Tendência"
                value={String(shopHealth.index.trend_score)}
                hint="direção + força"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Recomendação: <strong>{shopHealth.index.recommendation}</strong>
            </p>
            {shopHealth.insights.strengths.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Principais forças</p>
                <ul className="space-y-1 text-xs">
                  {shopHealth.insights.strengths.map((s) => (
                    <li key={`s-${s.module}`}>
                      <Badge variant="outline">{rotulo(MODULO, s.module)}</Badge>{" "}
                      <strong>{s.title}</strong> · {s.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {shopHealth.insights.risks.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Principais riscos</p>
                <ul className="space-y-1 text-xs">
                  {shopHealth.insights.risks.map((r) => (
                    <li key={`r-${r.module}`}>
                      <Badge variant="destructive">{rotulo(MODULO, r.module)}</Badge>{" "}
                      <strong>{r.title}</strong> · {r.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {shopHealth.insights.top_impactful_modules.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Módulos de maior impacto</p>
                <ul className="space-y-1 text-xs">
                  {shopHealth.insights.top_impactful_modules.map((m, i) => (
                    <li key={`i-${m.module}-${i}`}>
                      <Badge variant="outline">{rotulo(MODULO, m.module)}</Badge> {m.title} ·{" "}
                      {m.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {shopHealth.insights.evolution.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Evolução</p>
                <ul className="space-y-1 text-xs">
                  {shopHealth.insights.evolution.map((e, i) => (
                    <li key={`e-${i}`}>
                      <strong>{e.title}</strong> · {e.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {shopHealth.insights.priorities.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Prioridades sugeridas</p>
                <ul className="space-y-1 text-xs">
                  {shopHealth.insights.priorities.map((p, i) => (
                    <li key={`p-${i}`}>
                      <strong>{p.title}</strong> · {p.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {status ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Saúde da Sofia Concierge —{" "}
              <span
                className={
                  status.health.status === "HEALTHY"
                    ? "text-status-sucesso-fg"
                    : status.health.status === "WARNING"
                      ? "text-status-aviso-fg"
                      : "text-status-erro-fg"
                }
              >
                {rotulo(SAUDE_DA_SOFIA, status.health.status)}
              </span>
            </CardTitle>
            <CardDescription>
              Versão {status.version} · Pontuação {status.health.score}/100 · Prontidão{" "}
              {status.readiness.ready ? "pronta" : "em espera"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2 text-xs">
              {status.health.modules.map((m) => (
                <Badge key={m.key} variant={m.enabled ? "default" : "outline"}>
                  {m.key}:{" "}
                  {m.enabled ? "ligado" : m.porDecisao ? "desligado (decisão)" : "desligado"}
                </Badge>
              ))}
            </div>
            <dl className="text-xs space-y-1">
              <div>
                <dt className="inline font-medium">Limpeza: </dt>
                <dd className="inline text-muted-foreground">
                  {status.health.modules.find((m) => m.key === "retention")?.note ??
                    "estado não lido"}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium">Prazos da limpeza: </dt>
                <dd className="inline text-muted-foreground">
                  {status.health.prazos_da_limpeza === null
                    ? "não lido"
                    : status.health.prazos_da_limpeza
                        .map(
                          (p) =>
                            `${p.nome}: ${p.ligado ? prazoEmPalavras(p.dias) : `desligado (${prazoEmPalavras(p.dias)})`}${
                              p.ultimasLinhas === null
                                ? ", ainda sem execução"
                                : `, ${fmtNum(p.ultimasLinhas)} na última execução`
                            }`,
                        )
                        .join(" · ")}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium">Respostas expiradas por idade (24 h): </dt>
                <dd className="inline text-muted-foreground">
                  {status.health.fila.expiradas_por_idade_24h === null
                    ? "não lido"
                    : `${fmtNum(status.health.fila.expiradas_por_idade_24h)} (a mensagem do cliente segue no Atendimento para a equipe responder)`}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium">Paradas na fila há mais de 17 min: </dt>
                <dd className="inline text-muted-foreground">
                  {status.health.fila.paradas_na_fila === null
                    ? "não lido"
                    : fmtNum(status.health.fila.paradas_na_fila)}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium">
                  Enviadas sem registro no Atendimento (24 h):{" "}
                </dt>
                <dd className="inline text-muted-foreground">
                  {status.health.fila.enviadas_sem_registro_24h === null
                    ? "não lido"
                    : fmtNum(status.health.fila.enviadas_sem_registro_24h)}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium">Respostas a conferir com o cliente (24 h): </dt>
                <dd className="inline text-muted-foreground">
                  {status.health.fila.envios_a_revisar_24h === null
                    ? "não lido"
                    : fmtNum(status.health.fila.envios_a_revisar_24h)}
                </dd>
              </div>
            </dl>
            {status.health.alerts.length > 0 ? (
              <ul className="text-xs space-y-1">
                {status.health.alerts.map((a) => (
                  <li key={a.id} className="font-mono">
                    [{rotulo(SEVERIDADE, a.severity)}] {a.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">Sem alertas ativos.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {salesEngine ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Saúde do motor de vendas:{" "}
              <span
                className={
                  salesEngine.health.status === "HEALTHY"
                    ? "text-status-sucesso-fg"
                    : salesEngine.health.status === "WARNING"
                      ? "text-status-aviso-fg"
                      : "text-status-erro-fg"
                }
              >
                {rotulo(SAUDE_DA_SOFIA, salesEngine.health.status)}
              </span>
            </CardTitle>
            <CardDescription>
              {salesEngine.version} · Pontuação {salesEngine.health.score}/100 · Prontidão{" "}
              {salesEngine.ready ? "pronto" : "em espera"} · Ciclo: detectada → aplicada →
              convertida, ignorada ou expirada
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div>
                <p className="text-muted-foreground">Convertidas</p>
                <p className="font-mono tabular-nums">{opportunities?.by_status.converted ?? 0}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Ignoradas</p>
                <p className="font-mono tabular-nums">{opportunities?.by_status.ignored ?? 0}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Expiradas</p>
                <p className="font-mono tabular-nums">{opportunities?.by_status.expired ?? 0}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Tarefas agendadas</p>
                <p className="font-mono">
                  {rotulo(CHECAGEM, salesEngine.items.find((i) => i.key === "cron")?.status)} /{" "}
                  {rotulo(CHECAGEM, salesEngine.items.find((i) => i.key === "cleanup")?.status)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              {salesEngine.health.modules.map((m) => (
                <Badge key={m.key} variant={m.enabled ? "default" : "outline"}>
                  {m.key}: {m.enabled ? "ligado" : "desligado"}
                </Badge>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              {salesEngine.items.map((i) => (
                <Badge
                  key={i.key}
                  variant={
                    i.status === "pass"
                      ? "default"
                      : i.status === "warn"
                        ? "secondary"
                        : i.status === "fail"
                          ? "destructive"
                          : "outline"
                  }
                >
                  {i.key}: {rotulo(CHECAGEM, i.status)}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Relationship Engine (PR-030)</CardTitle>
          <CardDescription>
            Agregados de saúde do relacionamento cliente↔empresa, calculados pela engine e
            persistidos em <code>sofia_relationship_health</code>. Sem PII. Veja{" "}
            <code>docs/SOFIA_RELATIONSHIP_ENGINE.md</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div>
              <p className="text-muted-foreground">Registros no total</p>
              <p className="font-mono tabular-nums">{relationship?.total ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Pontuação média</p>
              <p className="font-mono tabular-nums">{relationship?.avg_score ?? 0}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Confiança média</p>
              <p className="font-mono tabular-nums">
                {relationship?.avg_confidence ?? 0}
                <span className="text-muted-foreground">%</span>
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Última sincronização</p>
              <p className="font-mono">
                {relationship?.last_sync_at
                  ? new Date(relationship.last_sync_at).toLocaleString("pt-BR")
                  : "—"}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <p className="text-muted-foreground mb-1">Faixas</p>
              <div className="flex flex-wrap gap-1">
                {(["excellent", "good", "regular", "attention", "critical"] as const).map((b) => (
                  <Badge key={b} variant="outline">
                    {rotulo(SAUDE_DA_SOFIA, b)}: {relationship?.bands[b] ?? 0}
                  </Badge>
                ))}
              </div>
            </div>
            <div>
              <p className="text-muted-foreground mb-1">Risco de perder o cliente</p>
              <div className="flex flex-wrap gap-1">
                {(["low", "medium", "high", "critical"] as const).map((r) => (
                  <Badge key={r} variant="outline">
                    {rotulo(RISCO, r)}: {relationship?.churn_risk[r] ?? 0}
                  </Badge>
                ))}
              </div>
            </div>
            <div>
              <p className="text-muted-foreground mb-1">Risco de inatividade</p>
              <div className="flex flex-wrap gap-1">
                {(["low", "medium", "high", "critical"] as const).map((r) => (
                  <Badge key={r} variant="outline">
                    {rotulo(RISCO, r)}: {relationship?.inactivity_risk[r] ?? 0}
                  </Badge>
                ))}
              </div>
            </div>
            <div>
              <p className="text-muted-foreground mb-1">Prioridade de recuperação</p>
              <div className="flex flex-wrap gap-1">
                {(["low", "medium", "high", "critical"] as const).map((r) => (
                  <Badge key={r} variant="outline">
                    {rotulo(PRIORIDADE, r)}: {relationship?.recovery_priority[r] ?? 0}
                  </Badge>
                ))}
              </div>
            </div>
            <div>
              <p className="text-muted-foreground mb-1">Engajamento</p>
              <div className="flex flex-wrap gap-1">
                {(["low", "medium", "high"] as const).map((r) => (
                  <Badge key={r} variant="outline">
                    {rotulo(RISCO, r)}: {relationship?.engagement[r] ?? 0}
                  </Badge>
                ))}
              </div>
            </div>
            <div>
              <p className="text-muted-foreground mb-1">Recorrência</p>
              <div className="flex flex-wrap gap-1">
                {(["sporadic", "occasional", "regular", "frequent"] as const).map((r) => (
                  <Badge key={r} variant="outline">
                    {rotulo(RECORRENCIA, r)}: {relationship?.recurrence[r] ?? 0}
                  </Badge>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-md border p-3 text-xs space-y-3">
            <div className="flex items-center justify-between">
              <p className="font-medium text-foreground">Dicas de relacionamento (PR-032)</p>
              <span className="text-muted-foreground">
                janela {relationship?.hints.window_days ?? 30}d · último{" "}
                {relationship?.hints.last_event_at
                  ? new Date(relationship.hints.last_event_at).toLocaleString("pt-BR")
                  : "—"}
              </span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <p className="text-muted-foreground">Total eventos</p>
                <p className="font-mono tabular-nums">{relationship?.hints.total ?? 0}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Gerados</p>
                <p className="font-mono tabular-nums">
                  {relationship?.hints.generated ?? 0}
                  <span className="text-muted-foreground">
                    {" "}
                    ({relationship?.hints.generated_rate ?? 0}%)
                  </span>
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Pulados</p>
                <p className="font-mono tabular-nums">
                  {relationship?.hints.skipped ?? 0}
                  <span className="text-muted-foreground">
                    {" "}
                    ({relationship?.hints.skipped_rate ?? 0}%)
                  </span>
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Dias com coleta</p>
                <p className="font-mono tabular-nums">{relationship?.hints.daily.length ?? 0}</p>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <p className="text-muted-foreground mb-1">Tipos de dica mais frequentes</p>
                <div className="flex flex-wrap gap-1">
                  {Object.entries(relationship?.hints.by_hint_type ?? {})
                    .filter(([, n]) => n > 0)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 6)
                    .map(([k, n]) => (
                      <Badge key={k} variant="outline">
                        {k}: {n}
                      </Badge>
                    ))}
                  {Object.values(relationship?.hints.by_hint_type ?? {}).every((n) => n === 0) ? (
                    <span className="text-muted-foreground">—</span>
                  ) : null}
                </div>
              </div>
              <div>
                <p className="text-muted-foreground mb-1">Prioridades</p>
                <div className="flex flex-wrap gap-1">
                  {(["critical", "high", "medium", "low"] as const).map((p) => (
                    <Badge key={p} variant="outline">
                      {rotulo(PRIORIDADE, p)}: {relationship?.hints.by_priority[p] ?? 0}
                    </Badge>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-muted-foreground mb-1">Momentos sugeridos</p>
                <div className="flex flex-wrap gap-1">
                  {(["now", "after_booking", "post_service", "later", "never"] as const).map(
                    (m) => (
                      <Badge key={m} variant="outline">
                        {rotulo(MOMENTO, m)}: {relationship?.hints.by_moment[m] ?? 0}
                      </Badge>
                    ),
                  )}
                </div>
              </div>
            </div>
            <p className="text-muted-foreground">
              Gravação controlada por <code>SOFIA_RELATIONSHIP_HINT_PERSISTENCE_ENABLED</code>. Sem
              PII, sem envio, sem campanha.
            </p>
          </div>

          <div className="rounded-md border p-3 text-xs space-y-3">
            <div className="flex items-center justify-between">
              <p className="font-medium text-foreground">Previsão de retorno (PR-033)</p>
              <span className="text-muted-foreground">
                janela {relationship?.predictor.window_days ?? 30}d · última reativação{" "}
                {relationship?.predictor.last_reactivation_at
                  ? new Date(relationship.predictor.last_reactivation_at).toLocaleString("pt-BR")
                  : "—"}
              </span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <p className="text-muted-foreground">Clientes em atraso</p>
                <p className="font-mono tabular-nums">
                  {relationship?.predictor.overdue_clients ?? 0}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Reativações</p>
                <p className="font-mono tabular-nums">
                  {relationship?.predictor.reactivations_detected ?? 0}
                  <span className="text-muted-foreground">
                    {" "}
                    ({relationship?.predictor.reactivation_rate ?? 0}%)
                  </span>
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Retorno médio</p>
                <p className="font-mono tabular-nums">
                  {relationship?.predictor.avg_days_to_return ?? "—"}
                  <span className="text-muted-foreground"> dias</span>
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Precisão janela</p>
                <p className="font-mono tabular-nums">
                  {relationship?.predictor.prediction_window_accuracy ?? 0}%
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <p className="text-muted-foreground mb-1">Urgência (dicas geradas)</p>
                <div className="flex flex-wrap gap-1">
                  {(["critical", "high", "medium", "low", "none"] as const).map((u) => (
                    <Badge key={u} variant="outline">
                      {rotulo(URGENCIA, u)}: {relationship?.predictor.by_urgency[u] ?? 0}
                    </Badge>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-muted-foreground mb-1">Reativação por tipo</p>
                <div className="flex flex-wrap gap-1">
                  {(relationship?.predictor.by_hint_type ?? [])
                    .filter((t) => t.generated > 0)
                    .slice(0, 6)
                    .map((t) => (
                      <Badge key={t.hint_type} variant="outline">
                        {t.hint_type}: {t.reactivated}/{t.generated} ({t.reactivation_rate}%)
                      </Badge>
                    ))}
                  {(relationship?.predictor.by_hint_type ?? []).length === 0 ? (
                    <span className="text-muted-foreground">—</span>
                  ) : null}
                </div>
              </div>
            </div>
            <p className="text-muted-foreground">
              Cruzamento aproximado entre dicas e agendamentos seguintes. Apenas leitura, sem envio,
              sem campanha, sem automação.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* PR-034 — Return Prediction Analytics (drift) */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Return Prediction Analytics (PR-034)</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-3 text-sm">
            <div>
              <p className="font-medium text-foreground">Desvio e precisão histórica</p>
              <p className="text-muted-foreground text-xs">
                janela {relationship?.drift.window_days ?? 90}d · última previsão{" "}
                {relationship?.drift.last_prediction_at
                  ? new Date(relationship.drift.last_prediction_at).toLocaleString("pt-BR")
                  : "—"}
              </p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Total de previsões</p>
                <p className="text-xl font-semibold text-foreground">
                  {relationship?.drift.total_predictions ?? 0}
                </p>
              </div>
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Avaliadas</p>
                <p className="text-xl font-semibold text-foreground">
                  {relationship?.drift.evaluated_predictions ?? 0}
                </p>
              </div>
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Precisão</p>
                <p className="text-xl font-semibold text-foreground">
                  {relationship?.drift.prediction_accuracy ?? 0}%
                </p>
              </div>
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Índice de desvio</p>
                <p className="text-xl font-semibold text-foreground">
                  {relationship?.drift.drift_score ?? 0}
                </p>
              </div>
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Erro médio (dias)</p>
                <p className="text-xl font-semibold text-foreground">
                  {relationship?.drift.average_error_days ?? "—"}
                </p>
              </div>
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Erro mediano (dias)</p>
                <p className="text-xl font-semibold text-foreground">
                  {relationship?.drift.median_error_days ?? "—"}
                </p>
              </div>
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Dentro da janela %</p>
                <p className="text-xl font-semibold text-foreground">
                  {(() => {
                    const i = relationship?.drift.predictions_inside_window ?? 0;
                    const o = relationship?.drift.predictions_outside_window ?? 0;
                    const t = i + o;
                    return t > 0 ? Math.round((i / t) * 1000) / 10 : 0;
                  })()}
                  %
                </p>
              </div>
              <div className="rounded border border-border bg-muted/40 p-3">
                <p className="text-xs text-muted-foreground">Atrasadas %</p>
                <p className="text-xl font-semibold text-foreground">
                  {(() => {
                    const ov = relationship?.drift.overdue_count ?? 0;
                    const tot = relationship?.drift.total_predictions ?? 0;
                    return tot > 0 ? Math.round((ov / tot) * 1000) / 10 : 0;
                  })()}
                  %
                </p>
              </div>
            </div>
            <div>
              <p className="font-medium text-foreground mb-1">Distribuição por urgência</p>
              <div className="flex flex-wrap gap-2">
                {(["none", "low", "medium", "high", "critical"] as const).map((u) => (
                  <Badge key={u} variant="outline" className="text-xs">
                    {rotulo(URGENCIA, u)}: {relationship?.drift.by_urgency[u] ?? 0}
                  </Badge>
                ))}
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              Registros históricos de previsões de retorno cruzados com visitas reais. Somente
              agregados — nunca PII, nunca individual.
            </p>
          </div>
          {relationship?.drift && relationship.drift.recent_snapshots.length > 0 ? (
            <div className="mt-4 border-t pt-4 space-y-2">
              <div className="text-sm font-medium">Conferência das previsões (PR-035)</div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <div className="text-muted-foreground">Último registro</div>
                  <div className="font-mono">
                    {relationship.drift.last_snapshot_at
                      ? new Date(relationship.drift.last_snapshot_at).toLocaleString()
                      : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Situação</div>
                  <div className="font-mono">
                    {rotulo(CONFERENCIA, relationship.drift.last_backtest_status)}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Estabelecimentos em degradação</div>
                  <div className="font-mono">{relationship.drift.shops_in_degradation}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Tendência</div>
                  <div className="font-mono">
                    precisão {rotulo(TENDENCIA, relationship.drift.accuracy_trend)} · desvio{" "}
                    {rotulo(TENDENCIA, relationship.drift.drift_trend)}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
          {relationship?.alerts && relationship.alerts.last_evaluated_at ? (
            <div className="mt-4 border-t pt-4 space-y-2">
              <div className="text-sm font-medium">
                Return Drift Alerts (PR-036) ·{" "}
                <span className="font-mono">
                  {rotulo(SEVERIDADE, relationship.alerts.worst_severity)}
                </span>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <div className="text-muted-foreground">Última avaliação</div>
                  <div className="font-mono">
                    {new Date(relationship.alerts.last_evaluated_at).toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Alertas gerados</div>
                  <div className="font-mono">{relationship.alerts.alerts_generated}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Conferências desatualizadas</div>
                  <div className="font-mono">{relationship.alerts.stale_backtests}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Estabelecimentos em degradação</div>
                  <div className="font-mono">{relationship.alerts.shops_in_degradation}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Queda de acurácia</div>
                  <div className="font-mono">{relationship.alerts.accuracy_drops}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Pico de overdue</div>
                  <div className="font-mono">{relationship.alerts.overdue_spikes}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Estabelecimentos avaliados</div>
                  <div className="font-mono">{relationship.alerts.shops_evaluated}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Gravidades</div>
                  <div className="font-mono">
                    c{relationship.alerts.by_severity.critical ?? 0}·w
                    {relationship.alerts.by_severity.warning ?? 0}·i
                    {relationship.alerts.by_severity.info ?? 0}
                  </div>
                </div>
              </div>
            </div>
          ) : null}
          {relationship?.action_policy ? (
            <div className="mt-4 border-t pt-4 space-y-2">
              <div className="text-sm font-medium">
                Relationship Action Policy (PR-037)
                {!relationship.action_policy.persistence_enabled ? (
                  <Badge variant="outline" className="ml-2">
                    só registro
                  </Badge>
                ) : null}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <div className="text-muted-foreground">Recomendações geradas</div>
                  <div className="font-mono">
                    {relationship.action_policy.recommendations_generated}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Suprimidas</div>
                  <div className="font-mono">
                    {relationship.action_policy.recommendations_suppressed}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Precisam de uma pessoa</div>
                  <div className="font-mono">{relationship.action_policy.requires_human}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Confiança média</div>
                  <div className="font-mono">{relationship.action_policy.avg_confidence}</div>
                </div>
              </div>
              {!relationship.action_policy.persistence_enabled ? (
                <p className="text-xs text-muted-foreground">
                  Persistência ainda não habilitada — métricas aparecem aqui assim que eventos forem
                  agregados. Decisões atuais são só consultivas, sem execução automática.
                </p>
              ) : null}
            </div>
          ) : null}
          {relationship?.review ? (
            <div className="mt-4 border-t pt-4 space-y-2">
              <div className="text-sm font-medium">
                Revisão das recomendações (PR-039)
                <Badge variant="outline" className="ml-2">
                  últimos {relationship.review.window_days}d
                </Badge>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div>
                  <div className="text-muted-foreground">Pendentes</div>
                  <div className="font-mono">{relationship.review.pending}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Concluídas</div>
                  <div className="font-mono">{relationship.review.completed}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Descartadas</div>
                  <div className="font-mono">{relationship.review.dismissed}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Expiradas</div>
                  <div className="font-mono">{relationship.review.expired}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Revisadas hoje</div>
                  <div className="font-mono">{relationship.review.reviewed_today}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Taxa de revisão</div>
                  <div className="font-mono">{relationship.review.review_rate}%</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Tempo médio até revisão</div>
                  <div className="font-mono">
                    {relationship.review.avg_review_duration_ms > 0
                      ? `${Math.round(relationship.review.avg_review_duration_ms / 3600000)}h`
                      : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Total revisadas</div>
                  <div className="font-mono">{relationship.review.total_reviewed}</div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Apenas agregados administrativos. Nenhuma execução automática é disparada por
                revisões.
              </p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Pontuação média"
          value={hasData ? fmtNum(data!.avg_score) : "—"}
          hint="0–100 (PR-016)"
        />
        <MetricCard
          label="Faixa de qualidade mais comum"
          value={hasData && band ? rotulo(FAIXA_DE_QUALIDADE, band) : "—"}
          hint="excelente, muito boa, boa, regular ou fraca"
        />
        <MetricCard
          label="Perguntas repetidas detectadas"
          value={hasData ? fmtNum(data!.avg_repeated_detected) : "—"}
          hint="média por conversa"
        />
        <MetricCard
          label="Perguntas evitadas"
          value={hasData ? fmtNum(data!.avg_repeated_avoided) : "—"}
          hint="atribuído à orientação do roteiro"
        />
        <MetricCard
          label="Turnos economizados"
          value={hasData ? fmtNum(data!.avg_turns_saved) : "—"}
          hint="estimativa de trocas a menos"
        />
        <MetricCard
          label="Orientação aplicada"
          value={hasData ? fmtNum(data!.guidance_usage_rate, "%") : "—"}
          hint="% das conversas com a orientação ligada"
        />
        <MetricCard
          label="Teste com orientação ligada e desligada (pontuação)"
          value={
            hasData
              ? `${onGroup ? fmtNum(onGroup.avg_score) : "—"} / ${offGroup ? fmtNum(offGroup.avg_score) : "—"}`
              : "— / —"
          }
          hint="teste A/B do atendimento"
        />
        <MetricCard
          label="Eventos persistidos"
          value={hasData ? String(data!.total_events) : "—"}
          hint={`janela ${data?.window_days ?? 14}d`}
        />
        <MetricCard
          label="Perguntas desnecessárias"
          value={hasData ? fmtNum(data!.avg_unnecessary) : "—"}
          hint="média por conversa"
        />
        <MetricCard
          label="Dias com coleta"
          value={hasData ? String(data!.daily.length) : "—"}
          hint="dias distintos na janela"
        />
        <MetricCard
          label="Ligada / eventos"
          value={onGroup ? String(onGroup.events) : "—"}
          hint="com orientação"
        />
        <MetricCard
          label="Desligada / eventos"
          value={offGroup ? String(offGroup.events) : "—"}
          hint="sem orientação"
        />
      </div>

      {hasData ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <MetricCard
            label="Taxa de intenção não reconhecida"
            value={fmtNum(data!.unknown_intent_rate, "%")}
            hint="conversas sem intenção reconhecida (PR-011)"
          />
          <MetricCard
            label="Taxa de passagem para pessoa"
            value={fmtNum(data!.handoff_rate, "%")}
            hint="pediu ou precisou de atendimento humano"
          />
        </div>
      ) : null}

      {hasData ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Top intenções</CardTitle>
              <CardDescription>Intenções mais frequentes na janela</CardDescription>
            </CardHeader>
            <CardContent>
              {data!.top_intents.length === 0 ? (
                <p className="text-xs text-muted-foreground">Sem dados de intenção.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {data!.top_intents.map((it) => (
                    <li key={it.key} className="flex items-center justify-between tabular-nums">
                      <span className="font-mono text-xs">{it.key}</span>
                      <span className="text-muted-foreground">
                        {it.events} · {it.share}%
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Top jornadas</CardTitle>
              <CardDescription>Estágios de jornada mais frequentes</CardDescription>
            </CardHeader>
            <CardContent>
              {data!.top_journeys.length === 0 ? (
                <p className="text-xs text-muted-foreground">Sem dados de jornada.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {data!.top_journeys.map((it) => (
                    <li key={it.key} className="flex items-center justify-between tabular-nums">
                      <span className="font-mono text-xs">{it.key}</span>
                      <span className="text-muted-foreground">
                        {it.events} · {it.share}%
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Motor de vendas: perfil de clientes (PR-022)</CardTitle>
          <CardDescription>
            Distribuição agregada de {sales?.total_profiles ?? 0} perfis guardados. Nenhuma venda ou
            recomendação automática.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
            {(
              [
                ["Novos", "new"],
                ["Recorrentes", "returning"],
                ["Fiéis", "loyal"],
                ["VIP candidato", "vip_candidate"],
                ["VIP", "vip"],
              ] as const
            ).map(([label, key]) => (
              <div key={key} className="rounded-md border p-3">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-xl tabular-nums">{sales?.customer_types?.[key] ?? 0}</p>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <p className="text-xs font-medium mb-1">Perfis de venda</p>
              <ul className="space-y-1 text-xs font-mono">
                {Object.entries(sales?.sales_profiles ?? {}).map(([k, v]) => (
                  <li key={k} className="flex justify-between">
                    <span>{k}</span>
                    <span className="text-muted-foreground tabular-nums">{v}</span>
                  </li>
                ))}
                {sales && Object.keys(sales.sales_profiles).length === 0 ? (
                  <li className="text-muted-foreground">—</li>
                ) : null}
              </ul>
            </div>
            <div>
              <p className="text-xs font-medium mb-1">Perfis de recomendação</p>
              <ul className="space-y-1 text-xs font-mono">
                {Object.entries(sales?.recommendation_profiles ?? {}).map(([k, v]) => (
                  <li key={k} className="flex justify-between">
                    <span>{k}</span>
                    <span className="text-muted-foreground tabular-nums">{v}</span>
                  </li>
                ))}
                {sales && Object.keys(sales.recommendation_profiles).length === 0 ? (
                  <li className="text-muted-foreground">—</li>
                ) : null}
              </ul>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Última sincronização</p>
              <p className="font-mono">
                {sales?.last_sync_at ? new Date(sales.last_sync_at).toLocaleString("pt-BR") : "—"}
              </p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Última criação</p>
              <p className="font-mono">
                {sales?.last_created_at
                  ? new Date(sales.last_created_at).toLocaleString("pt-BR")
                  : "—"}
              </p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Total persistidos</p>
              <p className="font-mono tabular-nums">{sales?.total_profiles ?? 0}</p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Idade média (dias)</p>
              <p className="font-mono tabular-nums">{sales?.avg_profile_age_days ?? "—"}</p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Fidelidade: {sales?.loyalty_members ?? 0} · Confiança média:{" "}
            {sales?.avg_confidence ?? 0}. Nunca expõe PII. Retenção: 365 dias (cron diário).
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Oportunidades de venda (PR-025)</CardTitle>
          <CardDescription>
            Detecção só consultiva, guardada em sofia_opportunities. Nenhuma venda automática,
            nenhuma ferramenta executada, nenhum roteiro alterado. Apenas agregados: nunca expõe
            dado pessoal.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Total (30d)</p>
              <p className="font-mono tabular-nums text-base">
                {opportunities?.total_opportunities ?? 0}
              </p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Pontuação média</p>
              <p className="font-mono tabular-nums text-base">{opportunities?.avg_score ?? 0}</p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Persistência</p>
              <p className="font-mono">
                {opportunities?.persistence_enabled ? "ligada" : "desligada"}
              </p>
            </div>
            <div className="rounded-md border p-3">
              <p className="text-muted-foreground">Situação</p>
              <p className="font-mono">{opportunities?.has_data ? "com dados" : "sem dados"}</p>
            </div>
          </div>
          <div>
            <p className="text-xs font-medium mb-1">Por tipo</p>
            <ul className="grid grid-cols-2 md:grid-cols-3 gap-1 text-xs font-mono">
              {Object.entries(opportunities?.by_type ?? {}).map(([k, v]) => (
                <li key={k} className="flex justify-between rounded border px-2 py-1">
                  <span>{k}</span>
                  <span className="text-muted-foreground tabular-nums">{v}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <p className="text-xs font-medium mb-1">Por faixa</p>
              <ul className="grid grid-cols-2 gap-1 text-xs font-mono">
                {Object.entries(opportunities?.by_band ?? {}).map(([k, v]) => (
                  <li key={k} className="flex justify-between rounded border px-2 py-1">
                    <span>{rotulo(FAIXA_DE_OPORTUNIDADE, k)}</span>
                    <span className="text-muted-foreground tabular-nums">{v}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-xs font-medium mb-1">Por status</p>
              <ul className="grid grid-cols-2 gap-1 text-xs font-mono">
                {Object.entries(opportunities?.by_status ?? {}).map(([k, v]) => (
                  <li key={k} className="flex justify-between rounded border px-2 py-1">
                    <span>{rotulo(SITUACAO_DA_OPORTUNIDADE, k)}</span>
                    <span className="text-muted-foreground tabular-nums">{v}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div>
            <p className="text-xs font-medium mb-1">Por dia</p>
            {opportunities?.daily_counts.length ? (
              <ul className="text-xs font-mono space-y-0.5">
                {opportunities.daily_counts.map((d) => (
                  <li key={d.day} className="flex justify-between">
                    <span>{d.day}</span>
                    <span className="text-muted-foreground tabular-nums">{d.count}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">— sem dados agregados ainda —</p>
            )}
          </div>
          <div className="rounded-md border border-dashed p-3 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium">Dicas de venda (PR-026): consultivas</p>
              <span className="text-xs font-mono text-muted-foreground">
                {opportunities?.sales_hints.hints_enabled ? "ligadas" : "desligadas"}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              As dicas são apenas sugestões consultivas para a Sofia. Nunca vendem, nunca prometem
              preço, nunca inventam promoção, nunca confirmam disponibilidade. No máximo 1 hint por
              turno.
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs font-mono">
              <div className="rounded border px-2 py-1">
                <p className="text-muted-foreground text-xs">Gerados</p>
                <p className="tabular-nums">{opportunities?.sales_hints.generated ?? 0}</p>
              </div>
              <div className="rounded border px-2 py-1">
                <p className="text-muted-foreground text-xs">Aplicados</p>
                <p className="tabular-nums">{opportunities?.sales_hints.applied ?? 0}</p>
              </div>
              <div className="rounded border px-2 py-1">
                <p className="text-muted-foreground text-xs">Pulados</p>
                <p className="tabular-nums">{opportunities?.sales_hints.skipped ?? 0}</p>
              </div>
              <div className="rounded border px-2 py-1">
                <p className="text-muted-foreground text-xs">Taxa de oferta na hora</p>
                <p className="tabular-nums">
                  {Math.round((opportunities?.sales_hints.should_offer_now_rate ?? 0) * 100)}%
                </p>
              </div>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1">Top tipos elegíveis (proxy)</p>
              {opportunities?.sales_hints.top_types.length ? (
                <ul className="flex flex-wrap gap-1 text-xs font-mono">
                  {opportunities.sales_hints.top_types.map((t) => (
                    <li key={t.type} className="rounded border px-2 py-0.5">
                      {t.type}
                      <span className="text-muted-foreground tabular-nums"> · {t.count}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">— sem oportunidades elegíveis —</p>
              )}
            </div>
            {!opportunities?.sales_hints.persisted ? (
              <p className="text-xs text-muted-foreground">
                Os números das dicas ainda não são guardados (só registro). As contagens agregadas
                chegam no PR-027.
              </p>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            Apenas agregados. Nunca expõe telefone, nome, mensagens, comandos, chaves ou segredos.
          </p>
        </CardContent>
      </Card>

      {!hasData ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {isLoading ? "Carregando agregados…" : "Sem dados persistidos no período"}
            </CardTitle>
            <CardDescription>
              Os eventos <code>conversation_quality_finished</code> são gravados em{" "}
              <code>sofia_quality_events</code> apenas quando há tráfego na Sofia com Concierge
              habilitado. Habilite <code>SOFIA_DECISION_HINTS_ENABLED=true</code> e{" "}
              <code>SOFIA_PROMPT_GUIDANCE_ENABLED=true</code> para coletar dados.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {error ? <p>Falha ao carregar agregados.</p> : null}
            <p>
              Esta tela nunca expõe PII (telefone, nome, mensagens, prompts, tokens, secrets ou
              disponibilidade).
            </p>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
