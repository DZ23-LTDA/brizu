import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ListaOcultaAoSuporte } from "@/components/admin/lista-oculta-ao-suporte";
import { SimpleCrud } from "@/components/admin/simple-crud";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { lazy, Suspense } from "react";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

// recharts fica atrás de lazy(): import de módulo aqui entraria no grafo da
// entrada e a home pública baixaria 380 KiB de biblioteca de gráfico.
const GraficoDistribuicaoNps = lazy(() => import("@/components/charts/GraficoDistribuicaoNps"));

export const Route = createFileRoute("/_authenticated/admin/satisfacao")({
  component: SatisfacaoPage,
});

type Resp = { score: number; created_at: string };

function SatisfacaoPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const [data, setData] = useState<Resp[]>([]);

  useEffect(() => {
    // na troca de loja, limpa na hora e descarta a resposta atrasada da anterior
    setData([]);
    if (!shop) return;
    let cancelado = false;
    (async () => {
      const since = new Date(Date.now() - 90 * 86_400_000);
      const { data } = await supabase
        .from("nps_responses")
        .select("score, created_at")
        .eq("shop_id", shop.id)
        .gte("created_at", since.toISOString());
      if (!cancelado) setData((data ?? []) as unknown as Resp[]);
    })();
    return () => {
      cancelado = true;
    };
  }, [shop]);

  const total = data.length;
  const promoters = data.filter((d) => d.score >= 9).length;
  const passives = data.filter((d) => d.score >= 7 && d.score <= 8).length;
  const detractors = data.filter((d) => d.score <= 6).length;
  const nps = total > 0 ? Math.round(((promoters - detractors) / total) * 100) : 0;

  const distribution = Array.from({ length: 11 }, (_, i) => ({
    score: i,
    count: data.filter((d) => d.score === i).length,
  }));

  function barColor(score: number) {
    if (score >= 9) return "hsl(var(--primary))";
    if (score >= 7) return "hsl(var(--muted-foreground))";
    return "hsl(var(--destructive))";
  }

  if (emSuporte()) return <ListaOcultaAoSuporte />;

  return (
    <div className="space-y-6">
      <div className="grid gap-3 md:grid-cols-4">
        <KpiCard label="NPS" value={nps} subtitle="últimos 90 dias" big />
        <KpiCard label="Promotores" value={promoters} subtitle={pct(promoters, total)} />
        <KpiCard label="Neutros" value={passives} subtitle={pct(passives, total)} />
        <KpiCard label="Detratores" value={detractors} subtitle={pct(detractors, total)} />
      </div>

      <Card className="p-4">
        <h3 className="font-semibold text-sm mb-3">Distribuição de notas (0–10)</h3>
        {total === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">
            Sem respostas no período.
          </p>
        ) : (
          <Suspense
            fallback={
              <div className="h-[220px] flex items-center justify-center text-sm text-muted-foreground">
                Carregando gráfico…
              </div>
            }
          >
            <GraficoDistribuicaoNps distribuicao={distribution} corDaBarra={barColor} />
          </Suspense>
        )}
      </Card>

      <SimpleCrud
        title="Respostas NPS"
        description={doRamo("Notas e comentários dos clientes (0–10).")}
        table="nps_responses"
        readOnly
        fields={[
          { name: "score", label: "Nota (0–10)", type: "number", required: true },
          { name: "comment", label: "Comentário", type: "textarea" },
          {
            name: "category",
            label: "Categoria",
            type: "select",
            options: [
              { value: "promoter", label: "Promotor" },
              { value: "passive", label: "Neutro" },
              { value: "detractor", label: "Detrator" },
            ],
          },
        ]}
        columns={[
          {
            key: "score",
            label: "Nota",
            render: (v) => {
              const n = Number(v);
              const variant = n >= 9 ? "default" : n >= 7 ? "secondary" : "destructive";
              // no celular a primeira coluna vira título do cartão, sem rótulo: um número solto
              // não diz o que é
              return (
                <Badge variant={variant}>
                  <span className="mr-1 md:hidden">Nota</span>
                  {n}
                </Badge>
              );
            },
          },
          { key: "category", label: "Categoria" },
          { key: "comment", label: "Comentário" },
          { key: "created_at", label: "Data" },
        ]}
      />
    </div>
  );
}

function pct(n: number, total: number): string {
  if (total === 0) return "—";
  return `${Math.round((n / total) * 100)}%`;
}

function KpiCard({
  label,
  value,
  subtitle,
  big,
}: {
  label: string;
  value: number;
  subtitle: string;
  big?: boolean;
}) {
  return (
    <Card className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={big ? "text-4xl font-bold mt-1" : "text-2xl font-semibold mt-1"}>{value}</div>
      <div className="text-xs text-muted-foreground mt-1">{subtitle}</div>
    </Card>
  );
}
