import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { platformAnalyticsOverview } from "@/lib/platform-ops.functions";

export const Route = createFileRoute("/_authenticated/platform/analytics")({
  component: AnalyticsPage,
});

const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function AnalyticsPage() {
  const fn = useServerFn(platformAnalyticsOverview);
  const { data, isLoading } = useQuery({ queryKey: ["platform-analytics"], queryFn: () => fn() });

  if (isLoading || !data) return <div className="text-sm">Carregando métricas...</div>;

  const cards = [
    { label: "MRR", value: brl(data.mrr_cents) },
    { label: "ARR", value: brl(data.arr_cents) },
    { label: "ARPU", value: brl(data.arpu_cents) },
    { label: "LTV (estimado)", value: brl(data.ltv_cents) },
    { label: "GMV 30d (lojas)", value: brl(data.gmv_30d_cents) },
    { label: "Churn 30d", value: `${data.churn_rate_30d.toFixed(1)}%` },
    { label: "Trial → Pago", value: `${data.trial_conversion_rate.toFixed(1)}%` },
    { label: "Novos 30d", value: `${data.growth.new_30d} (vs ${data.growth.new_prev_30d})` },
  ];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Platform Analytics (M25)</h1>
        <p className="text-sm text-muted-foreground">Métricas executivas em tempo real.</p>
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((c) => (
          <Card key={c.label} className="p-5">
            <div className="text-xs text-muted-foreground">{c.label}</div>
            <div className="mt-1 text-2xl font-bold">{c.value}</div>
          </Card>
        ))}
      </div>

      <Card className="p-5">
        <h3 className="font-semibold mb-3">Status dos clientes</h3>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-sm">
          <div>
            <div className="text-muted-foreground">Total</div>
            <div className="text-xl font-bold">{data.counts.total}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Ativos</div>
            <div className="text-xl font-bold text-green-700 dark:text-green-400">
              {data.counts.active}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground">Trial</div>
            <div className="text-xl font-bold text-blue-600">{data.counts.trialing}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Past Due</div>
            <div className="text-xl font-bold text-yellow-600">{data.counts.past_due}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Cancelados</div>
            <div className="text-xl font-bold text-destructive">{data.counts.canceled}</div>
          </div>
        </div>
      </Card>
    </div>
  );
}
