import { dataPuraBR } from "@/lib/comum/format";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useState } from "react";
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
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { MenosReais } from "@/components/financeiro/menos-reais";
import { MinhasUnidades } from "@/components/financeiro/minhas-unidades";
import { separarDevolucoes } from "@/lib/financeiro/devolucoes";
import { lerRelatorio } from "@/lib/financeiro/relatorio";
import {
  dataValida,
  hojeNaLoja,
  inicioDoMes,
  inicioDoMesSeguinte,
  somarDias,
  relogioDaLoja,
} from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/relatorios")({
  head: () => ({ meta: [{ title: "Relatórios — Brizu" }] }),
  component: RelatoriosPage,
});

function brl(cents: number) {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Parte de um total em porcentagem inteira; sem total, 0. */
function porcento(parte: number, total: number) {
  return total > 0 ? Math.round((parte / total) * 100) : 0;
}

function RelatoriosPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });

  const idDe = useId();
  const idAte = useId();
  // enquanto ninguém escolhe as datas, o mês corrente no relógio da loja (que carrega depois da tela)
  const [escolhido, setEscolhido] = useState<{ from: string; to: string } | null>(null);
  const hoje = hojeNaLoja(new Date(), relogioDaLoja(shop));
  const { from, to } = escolhido ?? {
    from: inicioDoMes(hoje),
    to: somarDias(inicioDoMesSeguinte(hoje), -1),
  };
  // campo de data apagado (o input devolve "") ou fim antes do começo: sem período, sem consulta
  const periodoValido = dataValida(from) && dataValida(to) && from <= to;

  // as contas são feitas no banco: a API corta qualquer lista em 1.000 linhas
  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    enabled: !!shop?.id && periodoValido,
    queryKey: ["reports", shop?.id, from, to],
    queryFn: () => lerRelatorio(shop!.id, from, to),
  });

  const { devolucoes, despesas, resultado } = separarDevolucoes(
    data?.livro ?? { receitas_centavos: 0, despesas_centavos: 0 },
  );
  const ticketMedio = data?.atendimentos.concluidos
    ? Math.round(data.atendimentos.concluidos_centavos / data.atendimentos.concluidos)
    : 0;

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
            Desempenho de {from ? dataPuraBR(from) : "…"} até {to ? dataPuraBR(to) : "…"}
          </p>
        </div>
        <div className="flex gap-2 items-end">
          <div>
            <Label className="text-xs" htmlFor={idDe}>
              De
            </Label>
            <Input
              id={idDe}
              type="date"
              value={from}
              onChange={(e) => setEscolhido({ from: e.target.value, to })}
            />
          </div>
          <div>
            <Label className="text-xs" htmlFor={idAte}>
              Até
            </Label>
            <Input
              id={idAte}
              type="date"
              value={to}
              onChange={(e) => setEscolhido({ from, to: e.target.value })}
            />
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
            <TabsList className="h-auto flex-wrap justify-start">
              <TabsTrigger value="overview">Visão geral</TabsTrigger>
              <TabsTrigger value="clients">{doRamo("Clientes")}</TabsTrigger>
              <TabsTrigger value="services">Serviços</TabsTrigger>
              <TabsTrigger value="pros">Profissionais</TabsTrigger>
              <TabsTrigger value="finance">Resultado (DRE)</TabsTrigger>
              <TabsTrigger value="units">Minhas unidades</TabsTrigger>
            </TabsList>
            <TabsContent value="units">
              <MinhasUnidades de={from} ate={to} />
            </TabsContent>

            <TabsContent value="overview" className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <Calendar className="h-3 w-3" /> Agendamentos
                  </div>
                  <div className="text-2xl font-semibold mt-1">{data.atendimentos.total}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Concluídos</div>
                  <div className="text-2xl font-semibold mt-1 text-status-sucesso-fg">
                    {data.atendimentos.concluidos}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Cancelados</div>
                  <div className="text-2xl font-semibold mt-1 text-status-aviso-fg">
                    {data.atendimentos.cancelados}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">
                    No-show ({porcento(data.atendimentos.faltas, data.atendimentos.total)}%)
                  </div>
                  <div className="text-2xl font-semibold mt-1 text-status-erro-fg">
                    {data.atendimentos.faltas}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <TrendingUp className="h-3 w-3" /> Receita serviços
                  </div>
                  <div className="text-lg font-semibold mt-1 text-status-sucesso-fg">
                    {brl(data.atendimentos.concluidos_centavos)}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Ticket médio</div>
                  <div className="text-lg font-semibold mt-1">{brl(ticketMedio)}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">
                    {doRamo("Gasto médio por cliente")}
                  </div>
                  <div className="text-lg font-semibold mt-1">
                    {brl(data.clientes.gasto_medio_centavos)}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Resultado líquido</div>
                  <div
                    className={`text-lg font-semibold mt-1 ${resultado >= 0 ? "text-status-sucesso-fg " : "text-status-erro-fg "}`}
                  >
                    {brl(resultado)}
                  </div>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="clients" className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <Users className="h-3 w-3" />
                    {doRamo(" Total clientes")}
                  </div>
                  <div className="text-2xl font-semibold mt-1">{data.clientes.total}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Novos no período</div>
                  <div className="text-2xl font-semibold mt-1 text-status-sucesso-fg">
                    {data.clientes.novos}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Ativos (com histórico)</div>
                  <div className="text-2xl font-semibold mt-1">{data.clientes.com_historico}</div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">
                    {doRamo("Gasto médio por cliente")}
                  </div>
                  <div className="text-2xl font-semibold mt-1">
                    {brl(data.clientes.gasto_medio_centavos)}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Retenção (≥2 visitas)</div>
                  <div className="text-2xl font-semibold mt-1 text-status-sucesso-fg">
                    {porcento(data.clientes.voltaram, data.clientes.com_historico)}%
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">
                    {doRamo("Clientes perdidos (90 dias sem visita)")}
                  </div>
                  <div className="text-2xl font-semibold mt-1 text-status-erro-fg">
                    {porcento(data.clientes.perdidos, data.clientes.com_historico)}%
                  </div>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="services">
              <Card className="p-4">
                <h3 className="font-medium mb-3 flex items-center gap-2">
                  <Scissors className="h-4 w-4" /> Top 5 serviços
                </h3>
                {data.servicos.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nenhum atendimento concluído no período.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {data.servicos.map((s, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between border-b pb-2 last:border-0"
                      >
                        <div>
                          <div className="font-medium">{s.nome ?? "—"}</div>
                          <div className="text-xs text-muted-foreground">
                            {s.quantidade} atendimentos
                          </div>
                        </div>
                        <div className="font-semibold">{brl(s.centavos)}</div>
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
                {data.profissionais.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Sem atendimentos no período.</p>
                ) : (
                  <div className="space-y-2">
                    {data.profissionais.map((p, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between border-b pb-2 last:border-0"
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-6 text-center text-xs font-bold text-muted-foreground">
                            #{i + 1}
                          </div>
                          <div>
                            <div className="font-medium">{p.nome ?? "—"}</div>
                            <div className="text-xs text-muted-foreground">
                              {p.quantidade} atendimentos
                            </div>
                          </div>
                        </div>
                        <div className="font-semibold">{brl(p.centavos)}</div>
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
                    {brl(data.livro.receitas_centavos)}
                  </div>
                  {devolucoes > 0 && (
                    <div className="text-xs text-muted-foreground mt-1">
                      Devoluções <MenosReais>{brl(devolucoes)}</MenosReais>
                    </div>
                  )}
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground flex items-center gap-1">
                    <TrendingDown className="h-3 w-3 text-status-erro-fg" /> Despesas
                  </div>
                  <div className="text-2xl font-semibold mt-1 text-status-erro-fg">
                    {brl(despesas)}
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-xs text-muted-foreground">Resultado (DRE)</div>
                  <div
                    className={`text-2xl font-semibold mt-1 ${resultado >= 0 ? "text-status-sucesso-fg " : "text-status-erro-fg "}`}
                  >
                    {brl(resultado)}
                  </div>
                </Card>
              </div>
              <Card className="p-4 text-xs text-muted-foreground">
                DRE (Demonstração do Resultado) simplificado:{" "}
                {devolucoes > 0
                  ? "Receitas − Devoluções − Despesas no período"
                  : "Receitas − Despesas no período selecionado"}
                . A receita de serviços ({brl(data.atendimentos.concluidos_centavos)}) é a soma dos
                preços dos atendimentos concluídos no período. Ela pode ser diferente de Receitas,
                que segue o que foi cobrado, no dia em que entrou no Financeiro.
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
