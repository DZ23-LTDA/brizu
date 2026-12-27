import { dataPuraBR } from "@/lib/comum/format";
import { createFileRoute, Link, Outlet, useChildMatches } from "@tanstack/react-router";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  DollarSign,
  Loader2,
  Plus,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import {
  inicioDaListaDoMes,
  lerLancamentosDoMes,
  lerMesFinanceiro,
  type PaginaDeLancamentos,
} from "@/lib/financeiro/livro-do-mes";
import { separarDevolucoes } from "@/lib/financeiro/devolucoes";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import {
  hojeNaLoja,
  inicioDoMes,
  inicioDoMesSeguinte,
  somarDias,
  relogioDaLoja,
} from "@/lib/shop-clock";
import { ExportarParaOContadorDialog } from "@/components/admin/exportar-para-o-contador-dialog";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { LancamentosMudados } from "@/components/financeiro/lancamentos-mudados";
import { MenosReais } from "@/components/financeiro/menos-reais";
import { MudarLancamento } from "@/components/financeiro/mudar-lancamento";
import { NovoLancamento } from "@/components/financeiro/novo-lancamento";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/financeiro")({
  head: () => ({ meta: [{ title: "Entradas e saídas — Brizu" }] }),
  component: FinancePage,
});

function brl(cents: number) {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * As subtelas (/admin/financeiro/recebimentos e /cartoes) são rotas filhas
 * desta. Sem um <Outlet/>, elas nunca apareciam: a URL mudava e a tela
 * continuava a do Financeiro. Com uma filha ativa, mostra só a filha.
 */
function FinancePage() {
  const filhas = useChildMatches();
  if (filhas.length === 0) return <FinanceiroGeral />;
  // subtela: mantém um caminho de volta para o Financeiro (as abas ficam lá)
  return (
    <div className="space-y-3">
      <Link
        to="/admin/financeiro"
        className="inline-flex min-h-10 any-pointer-coarse:min-h-11 items-center text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        ← Financeiro
      </Link>
      <Outlet />
    </div>
  );
}

function FinanceiroGeral() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();

  const hoje = hojeNaLoja(new Date(), relogioDaLoja(shop));
  const mesCorrente = inicioDoMes(hoje);
  // 24 meses para trás, o mesmo limite do banco
  const mesMaisAntigo = `${Number(mesCorrente.slice(0, 4)) - 2}${mesCorrente.slice(4)}`;
  // preso à loja que o escolheu; nulo = o mês corrente, mesmo que ele vire com a tela aberta
  const [mesEscolhido, setMesEscolhido] = useState<{ loja: string; mes: string } | null>(null);
  const mesVisto =
    mesEscolhido &&
    mesEscolhido.loja === shop?.id &&
    mesEscolhido.mes < mesCorrente &&
    mesEscolhido.mes >= mesMaisAntigo
      ? mesEscolhido.mes
      : null;
  const mesNaTela = mesVisto ?? mesCorrente;
  const irPara = (mes: string) => setMesEscolhido({ loja: shop!.id, mes });

  const cats = useQuery({
    queryKey: ["fin-cats", shop?.id],
    enabled: !!shop?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("finance_categories")
        .select("*")
        .eq("shop_id", shop!.id)
        .order("name");
      if (error) throw error;
      return data ?? [];
    },
  });

  // somados no banco: a lista vem em páginas e nunca decide o total
  const mes = useQuery({
    queryKey: ["fin-mes", shop?.id, mesVisto],
    enabled: !!shop?.id,
    queryFn: () => lerMesFinanceiro(shop!.id, mesVisto),
  });
  const lancamentos = useInfiniteQuery({
    queryKey: ["fin-lancamentos", shop?.id, mesVisto],
    enabled: !!shop?.id,
    initialPageParam: (mesVisto
      ? inicioDaListaDoMes(mesVisto)
      : null) as PaginaDeLancamentos["proximo"],
    queryFn: ({ pageParam }) => lerLancamentosDoMes(shop!.id, pageParam),
    getNextPageParam: (pagina) => pagina.proximo,
  });
  const itens = lancamentos.data?.pages.flatMap((pagina) => pagina.itens) ?? [];
  const lerDeNovo = () => {
    void mes.refetch();
    if (lancamentos.isError) void lancamentos.refetch();
  };

  const [mudando, setMudando] = useState<{
    lancamento: PaginaDeLancamentos["itens"][number];
    acao: "corrigir" | "cancelar";
  } | null>(null);
  const reler = () => {
    for (const lista of ["fin-mes", "fin-lancamentos", "fin-mudados"])
      void qc.invalidateQueries({ queryKey: [lista, shop?.id] });
  };

  const [newCat, setNewCat] = useState({ name: "", kind: "income" as "income" | "expense" });
  const addCat = useMutation({
    mutationFn: async () => {
      if (!newCat.name.trim()) throw new Error("Nome obrigatório");
      const { error } = await supabase
        .from("finance_categories")
        .insert({ shop_id: shop!.id, name: newCat.name.trim(), kind: newCat.kind });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Categoria criada");
      setNewCat({ name: "", kind: "income" });
      qc.invalidateQueries({ queryKey: ["fin-cats", shop?.id] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const receitas = mes.data?.receitas_centavos ?? 0;
  const { devolucoes, despesas, resultado } = separarDevolucoes(
    mes.data ?? { receitas_centavos: 0, despesas_centavos: 0 },
  );
  // no DRE, a devolução tem linha própria: em cada categoria fica só o que não é devolução
  const categorias = (mes.data?.categorias ?? [])
    .map((c) => ({ ...c, total_centavos: c.total_centavos - (c.devolucoes_centavos ?? 0) }))
    .filter((c) => c.total_centavos > 0);
  const linhasDoDre = devolucoes
    ? [
        ...categorias.filter((c) => c.tipo === "income"),
        "devolucoes" as const,
        ...categorias.filter((c) => c.tipo === "expense"),
      ]
    : categorias;

  // Sem a leitura do mês não há total: mostra "—", nunca um R$ 0,00 que
  // a dona leria como mês zerado (PLANO-BRIZU 2.3).
  const kpi = (cents: number) => (mes.isSuccess ? brl(cents) : "—");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <DollarSign className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">Entradas e saídas</h1>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11"
            aria-label="Mês anterior"
            disabled={!shop || mesNaTela <= mesMaisAntigo}
            onClick={() => irPara(inicioDoMes(somarDias(mesNaTela, -1)))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {mesVisto
              ? `(${new Date(`${mesVisto}T12:00:00Z`).toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" })})`
              : "(mês atual)"}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11"
            aria-label="Mês seguinte"
            disabled={!mesVisto}
            onClick={() => irPara(inicioDoMesSeguinte(mesNaTela))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        {shop && (
          <div className="w-full sm:ml-auto sm:w-auto">
            <ExportarParaOContadorDialog shopId={shop.id} fuso={shop.timezone} />
          </div>
        )}
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="p-5 flex items-start gap-3">
          <TrendingUp className="h-5 w-5 text-status-sucesso-fg mt-1" />
          <div>
            <div className="text-sm text-muted-foreground">Receitas</div>
            <div className="text-2xl font-bold">{kpi(receitas)}</div>
            {devolucoes > 0 && (
              <div className="text-sm text-muted-foreground">
                Devoluções <MenosReais>{brl(devolucoes)}</MenosReais>
              </div>
            )}
          </div>
        </Card>
        <Card className="p-5 flex items-start gap-3">
          <TrendingDown className="h-5 w-5 text-status-faltou-fg mt-1" />
          <div>
            <div className="text-sm text-muted-foreground">Despesas</div>
            <div className="text-2xl font-bold">{kpi(despesas)}</div>
          </div>
        </Card>
        <Card className="p-5 flex items-start gap-3">
          <Wallet className="h-5 w-5 text-primary mt-1" />
          <div>
            <div className="text-sm text-muted-foreground">Resultado líquido</div>
            <div
              className={`text-2xl font-bold ${!mes.isSuccess ? "" : resultado >= 0 ? "text-status-sucesso-fg " : "text-status-faltou-fg "}`}
            >
              {kpi(resultado)}
            </div>
          </div>
        </Card>
      </div>

      <p className="text-xs text-muted-foreground">
        Ficam de fora: gorjeta, que é da equipe, e comissão paga.
      </p>

      {mes.isError && (
        <AvisoDeErro
          mensagem="Não foi possível carregar os lançamentos do mês. Os totais não estão certos."
          onTentar={lerDeNovo}
          tentando={mes.isFetching}
        />
      )}

      <Tabs defaultValue="caixa">
        <TabsList className="flex flex-wrap h-auto gap-1">
          <TabsTrigger value="caixa">Fluxo de Caixa</TabsTrigger>
          <TabsTrigger value="recebimentos" asChild>
            <Link to="/admin/financeiro/recebimentos">{doRamo("Pagamentos dos clientes")}</Link>
          </TabsTrigger>
          {/* o caixa mora numa tela só (/admin/caixa); a aba é o atalho */}
          <TabsTrigger value="sessao" asChild>
            <Link to="/admin/caixa">Abrir e fechar caixa</Link>
          </TabsTrigger>
          <TabsTrigger value="dre">Resultado (DRE)</TabsTrigger>
          <TabsTrigger value="mudados">Corrigidos e cancelados</TabsTrigger>
          <TabsTrigger value="categorias">Categorias</TabsTrigger>
        </TabsList>

        <TabsContent value="caixa" className="mt-4 space-y-4">
          {shop && (
            <NovoLancamento
              key={shop.id}
              loja={shop}
              categorias={cats.data ?? []}
              onLancou={(dia) => {
                // o que foi lançado noutro mês aparece no mês dele
                if (dia) irPara(inicioDoMes(dia));
                reler();
              }}
            />
          )}

          <Card className="p-0 overflow-hidden">
            {lancamentos.isLoading && (
              <div className="p-6 text-center">
                <Loader2 className="h-4 w-4 animate-spin mx-auto" />
              </div>
            )}
            <div className="divide-y divide-border">
              {itens.map((l) => (
                <div key={l.id} className="flex flex-wrap items-center gap-3 p-3">
                  <div className="text-xs text-muted-foreground w-24">{dataPuraBR(l.dia)}</div>
                  <div className="flex-1">
                    <div className="font-medium">{l.descricao || l.categoria || "—"}</div>
                    <div className="text-xs text-muted-foreground">
                      {[
                        l.categoria ?? "Sem categoria",
                        l.forma && rotuloMetodoPagamento(l.forma),
                        l.quem && `Lançado por ${l.quem}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                    {l.origem === "antigo" && (
                      <div className="text-xs text-muted-foreground">
                        Lançado antes desta função. Para acertar, faça um lançamento contrário.
                      </div>
                    )}
                  </div>
                  <div
                    className={`font-bold ${l.tipo === "income" ? "text-status-sucesso-fg " : "text-status-faltou-fg "}`}
                  >
                    {l.tipo === "income" ? "+" : "−"} {brl(l.centavos)}
                  </div>
                  {l.origem === "manual" && (
                    <div className="flex w-full flex-wrap justify-end gap-2">
                      {(["corrigir", "cancelar"] as const)
                        // depois do caixa fechado, o que saiu da gaveta não volta
                        .filter((acao) => acao === "corrigir" || l.caixa !== "closed")
                        .map((acao) => {
                          const rotulo = acao === "corrigir" ? "Corrigir" : "Cancelar lançamento";
                          return (
                            <Button
                              key={acao}
                              size="sm"
                              variant="ghost"
                              className="min-h-11"
                              aria-label={`${rotulo}: ${l.descricao || l.categoria || brl(l.centavos)}`}
                              onClick={() => setMudando({ lancamento: l, acao })}
                            >
                              {rotulo}
                            </Button>
                          );
                        })}
                    </div>
                  )}
                </div>
              ))}
              {lancamentos.isSuccess && itens.length === 0 && (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  Nenhum lançamento neste mês.
                </div>
              )}
            </div>
            {/* com o mês também em falha, o aviso do alto já diz e já repete as duas leituras */}
            {lancamentos.isError && !mes.isError && (
              <AvisoDeErro
                className="m-3"
                mensagem="Não foi possível carregar os lançamentos do mês."
                onTentar={() =>
                  void (lancamentos.isFetchNextPageError
                    ? lancamentos.fetchNextPage()
                    : lancamentos.refetch())
                }
                tentando={lancamentos.isFetching}
              />
            )}
            {lancamentos.hasNextPage && !lancamentos.isError && (
              <div className="border-t border-border p-3">
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-11 w-full sm:w-auto"
                  aria-disabled={lancamentos.isFetchingNextPage}
                  onClick={() => {
                    if (!lancamentos.isFetching) void lancamentos.fetchNextPage();
                  }}
                >
                  {lancamentos.isFetchingNextPage ? "Carregando…" : "Ver mais"}
                </Button>
              </div>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="dre" className="mt-4">
          <Card className="p-4 space-y-2">
            {!mes.isSuccess ? (
              <div className="text-sm text-muted-foreground">
                {mes.isError ? "Lançamentos indisponíveis agora." : "Carregando…"}
              </div>
            ) : (
              mes.data.categorias.length === 0 && (
                <div className="text-sm text-muted-foreground">Sem dados.</div>
              )
            )}
            {linhasDoDre.map((d) => {
              const devolucao = d === "devolucoes";
              const entra = !devolucao && d.tipo === "income";
              return (
                <div
                  key={devolucao ? d : `${d.tipo} ${d.categoria}`}
                  className="flex items-center justify-between py-1.5 border-b border-border last:border-0"
                >
                  <div className="flex items-center gap-2">
                    {entra ? (
                      <TrendingUp className="h-4 w-4 text-status-sucesso-fg" />
                    ) : (
                      <TrendingDown className="h-4 w-4 text-status-faltou-fg" />
                    )}
                    <span>{devolucao ? "Devoluções" : (d.nome ?? "Sem categoria")}</span>
                  </div>
                  <span
                    className={`font-semibold ${entra ? "text-status-sucesso-fg " : "text-status-faltou-fg "}`}
                  >
                    {devolucao ? <MenosReais>{brl(devolucoes)}</MenosReais> : brl(d.total_centavos)}
                  </span>
                </div>
              );
            })}
            <div className="pt-3 mt-3 border-t border-border flex justify-between font-bold">
              <span>Resultado</span>
              <span
                className={
                  !mes.isSuccess
                    ? ""
                    : resultado >= 0
                      ? "text-status-sucesso-fg"
                      : "text-status-faltou-fg"
                }
              >
                {kpi(resultado)}
              </span>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="mudados" className="mt-4">
          {shop && <LancamentosMudados loja={shop} />}
        </TabsContent>

        <TabsContent value="categorias" className="mt-4 space-y-4">
          <Card className="p-4">
            <div className="grid grid-cols-1 md:grid-cols-[1fr_160px_auto] gap-2">
              <Input
                placeholder="Nome (ex: Aluguel)"
                value={newCat.name}
                onChange={(e) => setNewCat({ ...newCat, name: e.target.value })}
              />
              <Select
                value={newCat.kind}
                onValueChange={(v: "income" | "expense") => setNewCat({ ...newCat, kind: v })}
              >
                <SelectTrigger aria-label="Tipo da categoria">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="income">Receita</SelectItem>
                  <SelectItem value="expense">Despesa</SelectItem>
                </SelectContent>
              </Select>
              <Button onClick={() => addCat.mutate()} disabled={addCat.isPending}>
                <Plus className="h-4 w-4 mr-1" /> Criar
              </Button>
            </div>
          </Card>
          <Card className="p-0 overflow-hidden">
            <div className="divide-y divide-border">
              {(cats.data ?? []).map((c) => (
                <div key={c.id} className="p-3 flex items-center justify-between">
                  <span>{c.name}</span>
                  <span
                    className={`text-xs ${c.kind === "income" ? "text-status-sucesso-fg " : "text-status-faltou-fg "}`}
                  >
                    {c.kind === "income" ? "Receita" : "Despesa"}
                  </span>
                </div>
              ))}
              {(cats.data?.length ?? 0) === 0 && (
                <div className="p-6 text-center text-sm text-muted-foreground">
                  Nenhuma categoria cadastrada.
                </div>
              )}
            </div>
          </Card>
        </TabsContent>
      </Tabs>
      {mudando && (
        <MudarLancamento
          key={mudando.lancamento.id}
          lancamento={mudando.lancamento}
          acao={mudando.acao}
          categorias={cats.data ?? []}
          hoje={hoje}
          onFechar={() => setMudando(null)}
          onMudou={reler}
        />
      )}
    </div>
  );
}
