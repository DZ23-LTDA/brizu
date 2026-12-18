import { useMemo } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Bot, Clock, MoonStar, CalendarCheck2, Loader2 } from "lucide-react";

import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/comum/format";
import { getSofiaImpactMetrics } from "@/lib/sofia/sofia-impact.functions";

type Props = {
  shopId: string;
  days?: number;
};

export function SofiaImpactDashboard({ shopId, days = 30 }: Props) {
  const fetchMetrics = useServerFn(getSofiaImpactMetrics);

  const { data, isLoading, error } = useQuery({
    queryKey: ["sofia-impact", shopId, days],
    queryFn: () => fetchMetrics({ data: { shopId, days } }),
    enabled: Boolean(shopId),
  });

  const chartData = useMemo(
    () =>
      (data?.serieDiaria ?? []).map((d) => ({
        ...d,
        label: new Date(d.date + "T12:00:00").toLocaleDateString("pt-BR", {
          day: "2-digit",
          month: "2-digit",
        }),
      })),
    [data?.serieDiaria],
  );

  if (isLoading) {
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card className="p-6 text-sm text-destructive">Erro ao carregar métricas da Sofia.</Card>
    );
  }

  const total = data?.totalAgendamentos ?? 0;
  const horas = data?.horasEconomizadas ?? 0;
  const faturamentoMadrugada = data?.faturamentoMadrugada ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Bot className="h-5 w-5 text-primary" />
        <h2 className="text-lg font-semibold">Impacto da Sofia · últimos {days} dias</h2>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <KpiCard
          icon={<CalendarCheck2 className="h-4 w-4" />}
          label="Agendamentos fechados pela Sofia"
          value={total.toString()}
        />
        <KpiCard
          icon={<Clock className="h-4 w-4" />}
          label="Horas de trabalho economizadas"
          value={`${horas.toFixed(1)}h`}
          hint={`${total} × 4 min/agendamento manual`}
        />
        <KpiCard
          icon={<MoonStar className="h-4 w-4" />}
          label="Faturamento gerado de madrugada (22h–08h)"
          value={formatMoney(faturamentoMadrugada)}
        />
      </div>

      <Card className="p-5">
        <div className="text-sm font-medium mb-3">Agendamentos fechados pela Sofia por dia</div>
        {chartData.length === 0 ? (
          <div className="h-[260px] flex items-center justify-center text-sm text-muted-foreground text-center px-4">
            Sofia ainda não fechou nenhum agendamento neste período.
          </div>
        ) : (
          <div className="h-[260px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="sofiaArea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" fontSize={12} />
                <YAxis allowDecimals={false} stroke="hsl(var(--muted-foreground))" fontSize={12} />
                <Tooltip
                  contentStyle={{
                    background: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                  formatter={(value: number, name) =>
                    name === "faturamento"
                      ? [formatMoney(value), "Faturamento"]
                      : [value, "Agendamentos"]
                  }
                />
                <Area
                  type="monotone"
                  dataKey="agendamentos"
                  stroke="hsl(var(--primary))"
                  fillOpacity={1}
                  fill="url(#sofiaArea)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="p-5">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {icon} {label}
      </div>
      <div className="text-3xl font-bold mt-1">{value}</div>
      {hint && <div className="text-xs text-muted-foreground mt-1">{hint}</div>}
    </Card>
  );
}
