import { createFileRoute } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  TrendingUp,
  TrendingDown,
  Users,
  Scissors,
  Calendar,
  Loader2,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { formatDateBR } from "@/lib/comum/format";

export const Route = createFileRoute("/_authenticated/admin/relatorios")({
  head: () => ({ meta: [{ title: "Relatórios — Brizu" }] }),
  component: RelatoriosPage,
});

function brl(cents: number) {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Instante de uma data do campo (AAAA-MM-DD) com a hora dada; vazio ou inválido vira null. */
function instanteOuNulo(dia: string, hora: string): string | null {
  if (!dia) return null;
  const instante = new Date(dia + hora);
  return Number.isNaN(instante.getTime()) ? null : instante.toISOString();
}

function RelatoriosPage() {
  const { shop } = useActiveShop({ kind: "admin" });

  const today = new Date();
  const firstDay = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
  const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0).toISOString().slice(0, 10);

  const idDe = useId();
  const idAte = useId();
  const [from, setFrom] = useState(firstDay);
  const [to, setTo] = useState(lastDay);

  // campo de data apagado (o input devolve ""): sem período, sem consulta; nunca um
  // Invalid Date que derruba a tela no render
  const fromISO = useMemo(() => instanteOuNulo(from, "T00:00:00"), [from]);
  const toISO = useMemo(() => instanteOuNulo(to, "T23:59:59"), [to]);
  const periodoValido = fromISO !== null && toISO !== null;

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    enabled: !!shop?.id && periodoValido,
    queryKey: ["reports", shop?.id, from, to],
    queryFn: async () => {
      if (!shop?.id || !fromISO || !toISO) return null;

      const [appts, finance, clients, services, professionals] = await Promise.all([
        supabase
          .from("appointments")
          .select("id,status,price,starts_at,professional_id,service_id,client_id")
          .eq("shop_id", shop.id)
          .gte("starts_at", fromISO)
          .lte("starts_at", toISO),
        supabase
          .from("finance_entries")
          .select("kind,amount_cents,entry_date,category_id")
          .eq("shop_id", shop.id)
          .gte("entry_date", from)
          .lte("entry_date", to),
        supabase.from("clients").select("id,name,created_at").eq("shop_id", shop.id),
        supabase.from("services").select("id,name").eq("shop_id", shop.id),
        supabase.from("professionals").select("id,name").eq("shop_id", shop.id),
      ]);

      // Para LTV/retenção, busca histórico completo (não apenas o período)
      const allAppts = await supabase
        .from("appointments")
        .select("id,status,price,starts_at,client_id,professional_id")
        .eq("shop_id", shop.id)
        .eq("status", "completed");

      // qualquer leitura que falha derruba o relatório inteiro: um zero no lugar de "não carregou"
      // faria a dona ler R$ 0,00 de receita ou 0 clientes como se fosse verdade
      const falha = [appts, finance, clients, services, professionals, allAppts].find(
        (r) => r.error,
      );
      if (falha?.error) throw falha.error;

      const a = appts.data ?? [];
      const f = finance.data ?? [];
      const sMap = new Map((services.data ?? []).map((s) => [s.id, s.name]));
      const pMap = new Map((professionals.data ?? []).map((p) => [p.id, p.name]));

      const completed = a.filter((x) => x.status === "completed");
      const canceled = a.filter((x) => x.status === "canceled");
      const noShow = a.filter((x) => x.status === "no_show");
      const revenueAppt = completed.reduce(
        (sum, x) => sum + Math.round((Number(x.price) || 0) * 100),
        0,
      );
      const income = f
        .filter((x) => x.kind === "income")
        .reduce((s, x) => s + (x.amount_cents || 0), 0);
      const expense = f
        .filter((x) => x.kind === "expense")
        .reduce((s, x) => s + (x.amount_cents || 0), 0);
      const avgTicket = completed.length > 0 ? Math.round(revenueAppt / completed.length) : 0;

      const perService = new Map<string, { name: string; count: number; revenue: number }>();
      for (const c of completed) {
        const key = c.service_id ?? "—";
        const cur = perService.get(key) ?? { name: sMap.get(key) ?? "—", count: 0, revenue: 0 };
        cur.count += 1;
        cur.revenue += Math.round((Number(c.price) || 0) * 100);
        perService.set(key, cur);
      }
      const topServices = [...perService.values()]
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 5);

      const perPro = new Map<string, { name: string; count: number; revenue: number }>();
      for (const c of completed) {
        if (!c.professional_id) continue;
        const cur = perPro.get(c.professional_id) ?? {
          name: pMap.get(c.professional_id) ?? "—",
          count: 0,
          revenue: 0,
        };
        cur.count += 1;
        cur.revenue += Math.round((Number(c.price) || 0) * 100);
        perPro.set(c.professional_id, cur);
      }
      const topPros = [...perPro.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10);

      const newClients = (clients.data ?? []).filter(
        (c) => c.created_at >= fromISO && c.created_at <= toISO,
      ).length;

      // LTV (média de receita histórica por cliente que já consumiu)
      const histByClient = new Map<string, { spent: number; visits: number; last: string }>();
      for (const c of allAppts.data ?? []) {
        if (!c.client_id) continue;
        const cur = histByClient.get(c.client_id) ?? { spent: 0, visits: 0, last: "" };
        cur.spent += Math.round((Number(c.price) || 0) * 100);
        cur.visits += 1;
        if (c.starts_at > cur.last) cur.last = c.starts_at;
        histByClient.set(c.client_id, cur);
      }
      const ltvValues = [...histByClient.values()].map((v) => v.spent);
      const ltv =
        ltvValues.length > 0
          ? Math.round(ltvValues.reduce((s, v) => s + v, 0) / ltvValues.length)
          : 0;

      // Retenção: clientes que retornaram (2+ visitas) / clientes que vieram alguma vez
      const returning = [...histByClient.values()].filter((v) => v.visits >= 2).length;
      const retentionPct =
        histByClient.size > 0 ? Math.round((returning / histByClient.size) * 100) : 0;

      // Churn: clientes sem visita há mais de 90 dias
      const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
      const churned = [...histByClient.values()].filter(
        (v) => new Date(v.last).getTime() < cutoff,
      ).length;
      const churnPct = histByClient.size > 0 ? Math.round((churned / histByClient.size) * 100) : 0;

      // Taxa de no-show
      const noShowPct = a.length > 0 ? Math.round((noShow.length / a.length) * 100) : 0;

      return {
        totals: {
          appts: a.length,
          completed: completed.length,
          canceled: canceled.length,
          noShow: noShow.length,
          noShowPct,
        },
        finance: { income, expense, net: income - expense, revenueAppt, avgTicket },
        topServices,
        topPros,
        clients: {
          newClients,
          totalClients: clients.data?.length ?? 0,
          ltv,
          retentionPct,
          churnPct,
          active: histByClient.size,
        },
      };
    },
  });

  if (!shop)
    return <div className="p-6 text-sm text-muted-foreground">Cadastre uma empresa primeiro.</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <BarChart3 className="h-6 w-6" /> Relatórios
          </h1>
          <p className="text-sm text-muted-foreground">
            {/* o campo de data vazio (apagado) não vira "Invalid Date" */}
            Desempenho de {from ? formatDateBR(from) : "…"} até {to ? formatDateBR(to) : "…"}
          </p>
        </div>
        <div className="flex gap-2 items-end">
          <div>
            <Label className="text-xs" htmlFor={idDe}>
              De
            </Label>
            <Input id={idDe} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs" htmlFor={idAte}>
              Até
            </Label>
            <Input id={idAte} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
      </div>

      {!periodoValido ? (
        <p className="p-8 text-sm text-muted-foreground" role="status">
          Escolha as duas datas do período para ver o relatório.
        </p>
      ) : isError && !data ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar os relatórios deste período."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      ) : isLoading || !data ? (
        <div className="flex items-center gap-2 p-8 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
        </div>
      ) : (
        <>
          {/* releitura que falhou: o relatório já carregado continua, com o aviso */}
          {isError && (
            <AvisoDeErro
              mensagem="Não foi possível atualizar os relatórios. Os números abaixo podem estar desatualizados."
              onTentar={() => void refetch()}
              tentando={isFetching}
            />
          )}
          <Tabs defaultValue="overview">
            <TabsList>
              <TabsTrigger value="overview">Visão geral</TabsTrigger>
              <TabsTrigger value="clients">Clientes</TabsTrigger>
              <TabsTrigger value="services">Serviços</TabsTrigger>
              <TabsTrigger value="pros">Profissionais</TabsTrigger>
              <TabsTrigger value="finance">Resultado (DRE)</TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <Calendar className="h-3 w-3" /> Agendamentos
                  </div>
                  <div className="text-2xl font-semibold mt-1">{data.totals.appts}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Concluídos</div>
                  <div className="text-2xl font-semibold mt-1 text-status-sucesso-fg">
                    {data.totals.completed}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Cancelados</div>
                  <div className="text-2xl font-semibold mt-1 text-status-aviso-fg">
                    {data.totals.canceled}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">
                    No-show ({data.totals.noShowPct}%)
                  </div>
                  <div className="text-2xl font-semibold mt-1 text-status-erro-fg">
                    {data.totals.noShow}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <TrendingUp className="h-3 w-3" /> Receita serviços
                  </div>
                  <div className="text-lg font-semibold mt-1 text-status-sucesso-fg">
                    {brl(data.finance.revenueAppt)}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Ticket médio</div>
                  <div className="text-lg font-semibold mt-1">{brl(data.finance.avgTicket)}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Gasto médio por cliente</div>
                  <div className="text-lg font-semibold mt-1">{brl(data.clients.ltv)}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Resultado líquido</div>
                  <div
                    className={`text-lg font-semibold mt-1 ${data.finance.net >= 0 ? "text-status-sucesso-fg " : "text-status-erro-fg "}`}
                  >
                    {brl(data.finance.net)}
                  </div>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="clients" className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <Users className="h-3 w-3" /> Total clientes
                  </div>
                  <div className="text-2xl font-semibold mt-1">{data.clients.totalClients}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Novos no período</div>
                  <div className="text-2xl font-semibold mt-1 text-status-sucesso-fg">
                    {data.clients.newClients}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Ativos (com histórico)</div>
                  <div className="text-2xl font-semibold mt-1">{data.clients.active}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Gasto médio por cliente</div>
                  <div className="text-2xl font-semibold mt-1">{brl(data.clients.ltv)}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Retenção (≥2 visitas)</div>
                  <div className="text-2xl font-semibold mt-1 text-status-sucesso-fg">
                    {data.clients.retentionPct}%
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">
                    Clientes perdidos (90 dias sem visita)
                  </div>
                  <div className="text-2xl font-semibold mt-1 text-status-erro-fg">
                    {data.clients.churnPct}%
                  </div>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="services">
              <Card className="p-4">
                <h3 className="font-medium mb-3 flex items-center gap-2">
                  <Scissors className="h-4 w-4" /> Top 5 serviços
                </h3>
                {data.topServices.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nenhum atendimento concluído no período.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {data.topServices.map((s, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between border-b pb-2 last:border-0"
                      >
                        <div>
                          <div className="font-medium">{s.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {s.count} atendimentos
                          </div>
                        </div>
                        <div className="font-semibold">{brl(s.revenue)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </TabsContent>

            <TabsContent value="pros">
              <Card className="p-4">
                <h3 className="font-medium mb-3 flex items-center gap-2">
                  <Users className="h-4 w-4" /> Ranking de profissionais
                </h3>
                {data.topPros.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Sem atendimentos no período.</p>
                ) : (
                  <div className="space-y-2">
                    {data.topPros.map((p, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between border-b pb-2 last:border-0"
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-6 text-center text-xs font-bold text-muted-foreground">
                            #{i + 1}
                          </div>
                          <div>
                            <div className="font-medium">{p.name}</div>
                            <div className="text-xs text-muted-foreground">
                              {p.count} atendimentos
                            </div>
                          </div>
                        </div>
                        <div className="font-semibold">{brl(p.revenue)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </TabsContent>

            <TabsContent value="finance" className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <TrendingUp className="h-3 w-3 text-status-sucesso-fg" /> Receitas
                  </div>
                  <div className="text-2xl font-semibold mt-1 text-status-sucesso-fg">
                    {brl(data.finance.income)}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <TrendingDown className="h-3 w-3 text-status-erro-fg" /> Despesas
                  </div>
                  <div className="text-2xl font-semibold mt-1 text-status-erro-fg">
                    {brl(data.finance.expense)}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Resultado (DRE)</div>
                  <div
                    className={`text-2xl font-semibold mt-1 ${data.finance.net >= 0 ? "text-status-sucesso-fg " : "text-status-erro-fg "}`}
                  >
                    {brl(data.finance.net)}
                  </div>
                </Card>
              </div>
              <Card className="p-4 text-xs text-muted-foreground">
                DRE (Demonstração do Resultado) simplificado: Receitas − Despesas no período
                selecionado. A receita de serviços ({brl(data.finance.revenueAppt)}) é registrada
                automaticamente quando o atendimento é marcado como concluído.
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
