import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Activity } from "lucide-react";
import { platformHealthSnapshot } from "@/lib/plataforma/platform-centers.functions";
import { rotulo, SITUACAO_DE_SAUDE } from "@/lib/comum/rotulos";

export const Route = createFileRoute("/_authenticated/platform/health")({
  component: HealthPage,
});

const SERVICE_LABEL: Record<string, string> = {
  database: "Banco de Dados",
  storage: "Storage",
  stripe: "Stripe",
  woovi: "Woovi (Pix)",
  evolution: "Evolution (WhatsApp)",
  lovable_ai: "Lovable AI Gateway",
  cron_hooks: "Entrega dos hooks de cron",
  troca_de_telefone: "Troca de telefone nas fichas",
};

function HealthPage() {
  const fn = useServerFn(platformHealthSnapshot);
  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["health-snapshot"],
    queryFn: () => fn(),
    refetchInterval: 60000,
  });

  if (isLoading)
    return <Card className="p-6 text-sm text-muted-foreground">Verificando serviços…</Card>;
  if (!data) return null;

  type BadgeVariant = "default" | "secondary" | "destructive" | "outline";
  const stat = (s: string): BadgeVariant =>
    s === "ok" ? "default" : s === "degraded" ? "secondary" : "destructive";

  // uptime simplificado: % de 'ok' nas últimas 100 amostras por serviço
  type HistRow = (typeof data.history)[number];
  const byService = new Map<string, HistRow[]>();
  data.history.forEach((h) => {
    if (!byService.has(h.service)) byService.set(h.service, []);
    byService.get(h.service)!.push(h);
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Activity className="w-6 h-6" />
        <div>
          <h1 className="text-2xl font-bold">Saúde da plataforma</h1>
          <p className="text-sm text-muted-foreground">
            Status, latência, uptime e erros, atualizados a cada 60s{isFetching && ", verificando…"}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {data.checks.map((c) => {
          const hist = byService.get(c.service) ?? [];
          const total = hist.length || 1;
          const ok = hist.filter((h) => h.status === "ok").length;
          const uptime = Math.round((ok / total) * 100);
          const avg = hist.length
            ? Math.round(hist.reduce((s, h) => s + (h.latency_ms ?? 0), 0) / hist.length)
            : c.latency_ms;
          return (
            <Card key={c.service} className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="font-semibold">{SERVICE_LABEL[c.service] ?? c.service}</div>
                <Badge variant={stat(c.status)}>{rotulo(SITUACAO_DE_SAUDE, c.status)}</Badge>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div>
                  <div className="text-muted-foreground">Latência</div>
                  <div className="font-mono">{c.latency_ms}ms</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Média</div>
                  <div className="font-mono">{avg}ms</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Uptime</div>
                  <div className="font-mono">{uptime}%</div>
                </div>
              </div>
              {c.message && (
                <div className="text-xs text-destructive truncate" title={c.message}>
                  {c.message}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      <Card className="p-4">
        <h2 className="font-semibold mb-2">Histórico recente</h2>
        <div
          tabIndex={0}
          role="region"
          aria-label="Histórico recente de verificações"
          className="divide-y divide-border max-h-96 overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {data.history.map((h) => (
            <div key={h.id} className="py-1.5 text-xs flex justify-between gap-2">
              <span>{new Date(h.checked_at).toLocaleString("pt-BR")}</span>
              <span className="font-mono">{SERVICE_LABEL[h.service] ?? h.service}</span>
              <Badge variant={stat(h.status)}>{rotulo(SITUACAO_DE_SAUDE, h.status)}</Badge>
              <span className="font-mono w-16 text-right">{h.latency_ms ?? "—"}ms</span>
            </div>
          ))}
          {!data.history.length && (
            <p className="text-sm text-muted-foreground text-center py-4">Sem histórico ainda.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
