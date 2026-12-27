import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { platformAnalyticsOverview } from "@/lib/plataforma/platform-ops.functions";

export const Route = createFileRoute("/_authenticated/platform/analytics")({
  component: AnalyticsPage,
});

const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function AnalyticsPage() {
  const fn = useServerFn(platformAnalyticsOverview);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["platform-analytics"],
    queryFn: () => fn(),
  });

  // com dados de uma leitura anterior, a tela os mantém e avisa que a atualização falhou
  const aviso = error && (
    <AvisoDeErro
      mensagem={mensagemDeErroParaTela(error)}
      onTentar={() => void refetch()}
      tentando={isFetching}
    />
  );
  if (aviso && !data) return aviso;
  if (!data) return <div className="text-sm">Carregando métricas...</div>;

  const cards = [
    { label: "MRR", value: brl(data.mrr_cents) },
    { label: "ARR", value: brl(data.arr_cents) },
    { label: "ARPU", value: brl(data.arpu_cents) },
    { label: "LTV (estimado)", value: brl(data.ltv_cents) },
    { label: "GMV 30d (estabelecimentos)", value: brl(data.gmv_30d_cents) },
    { label: "Taxa de cancelamento", value: `${data.churn_rate_30d.toFixed(1)}%` },
    { label: "Teste → pago", value: `${data.trial_conversion_rate.toFixed(1)}%` },
    { label: "Novos 30d", value: `${data.growth.new_30d} (vs ${data.growth.new_prev_30d})` },
  ];

  return (
    <div className="space-y-6">
      {aviso}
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
            <div className="text-xl font-bold text-status-sucesso-fg">{data.counts.active}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Em teste</div>
            <div className="text-xl font-bold text-status-info-fg">{data.counts.trialing}</div>
          </div>
          <div>
            <div className="text-muted-foreground">Past Due</div>
            <div className="text-xl font-bold text-status-aviso-fg">{data.counts.past_due}</div>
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
