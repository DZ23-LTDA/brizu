import { createFileRoute, Link, Outlet, useChildMatches } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  DollarSign,
  Plus,
  Loader2,
  TrendingUp,
  TrendingDown,
  Wallet,
  LockOpen,
  Lock,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useActiveShop } from "@/hooks/use-active-shop";
import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";
import { formatDateBR } from "@/lib/comum/format";
import { AVISO_FECHADO_SEM_VALORES } from "@/lib/financeiro/fechamento-de-caixa";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  openCashSession,
  closeCashSession,
  currentCashSession,
} from "@/lib/financeiro/finance.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/admin/financeiro")({
  head: () => ({ meta: [{ title: "Financeiro — Brizu" }] }),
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
  const { user } = useAuth();
  const { shop } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();

  const monthStart = useMemo(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
  }, []);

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

  const entries = useQuery({
    queryKey: ["fin-entries", shop?.id, monthStart],
    enabled: !!shop?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("finance_entries")
        .select("*, finance_categories(name)")
        .eq("shop_id", shop!.id)
        .gte("entry_date", monthStart)
        .order("entry_date", { ascending: false })
        .limit(500);
      if (error) throw error;
      return data ?? [];
    },
  });

  const [form, setForm] = useState({
    kind: "income" as "income" | "expense",
    amount: "",
    description: "",
    category_id: "",
  });
  const addEntry = useMutation({
    mutationFn: async () => {
      const cents = centavosDoCampo(form.amount);
      if (cents !== null && Number.isNaN(cents)) throw new Error(AVISO_FORMATO_REAIS);
      if (cents === null || cents <= 0) throw new Error("Informe um valor maior que zero.");
      const { error } = await supabase.from("finance_entries").insert({
        shop_id: shop!.id,
        kind: form.kind,
        amount_cents: cents,
        description: form.description || null,
        category_id: form.category_id || null,
        created_by: user!.id,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Lançamento criado");
      setForm({ kind: "income", amount: "", description: "", category_id: "" });
      qc.invalidateQueries({ queryKey: ["fin-entries", shop?.id, monthStart] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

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

  // KPIs
  const totals = useMemo(() => {
    const list = entries.data ?? [];
    const income = list
      .filter((e) => e.kind === "income")
      .reduce((s: number, e) => s + e.amount_cents, 0);
    const expense = list
      .filter((e) => e.kind === "expense")
      .reduce((s: number, e) => s + e.amount_cents, 0);
    return { income, expense, net: income - expense };
  }, [entries.data]);

  // DRE por categoria
  const dre = useMemo(() => {
    const list = entries.data ?? [];
    const map = new Map<string, { name: string; kind: string; total: number }>();
    for (const e of list) {
      const key = e.category_id ?? `__${e.kind}_sem_categoria`;
      const name = e.finance_categories?.name ?? "Sem categoria";
      const prev = map.get(key) ?? { name, kind: e.kind, total: 0 };
      prev.total += e.amount_cents;
      map.set(key, prev);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [entries.data]);

  // Sem a leitura dos lançamentos não há total: mostra "—", nunca um R$ 0,00 que
  // a dona leria como mês zerado (PLANO-BRIZU 2.3).
  const kpi = (cents: number) => (entries.isSuccess ? brl(cents) : "—");

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <DollarSign className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">Financeiro</h1>
        <span className="text-sm text-muted-foreground">(mês atual)</span>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="p-5 flex items-start gap-3">
          <TrendingUp className="h-5 w-5 text-status-sucesso-fg mt-1" />
          <div>
            <div className="text-sm text-muted-foreground">Receitas</div>
            <div className="text-2xl font-bold">{kpi(totals.income)}</div>
          </div>
        </Card>
        <Card className="p-5 flex items-start gap-3">
          <TrendingDown className="h-5 w-5 text-status-faltou-fg mt-1" />
          <div>
            <div className="text-sm text-muted-foreground">Despesas</div>
            <div className="text-2xl font-bold">{kpi(totals.expense)}</div>
          </div>
        </Card>
        <Card className="p-5 flex items-start gap-3">
          <Wallet className="h-5 w-5 text-primary mt-1" />
          <div>
            <div className="text-sm text-muted-foreground">Resultado líquido</div>
            <div
              className={`text-2xl font-bold ${!entries.isSuccess ? "" : totals.net >= 0 ? "text-status-sucesso-fg " : "text-status-faltou-fg "}`}
            >
              {kpi(totals.net)}
            </div>
          </div>
        </Card>
      </div>

      {entries.isError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"
        >
          <span>Não foi possível carregar os lançamentos do mês. Os totais não estão certos.</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void entries.refetch()}
            disabled={entries.isFetching}
          >
            Tentar de novo
          </Button>
        </div>
      )}

      <Tabs defaultValue="caixa">
        <TabsList className="flex flex-wrap h-auto gap-1">
          <TabsTrigger value="caixa">Fluxo de Caixa</TabsTrigger>
          <TabsTrigger value="recebimentos" asChild>
            <Link to="/admin/financeiro/recebimentos">Recebimentos Clientes</Link>
          </TabsTrigger>
          <TabsTrigger value="sessao">Sessão de Caixa</TabsTrigger>
          <TabsTrigger value="dre">DRE</TabsTrigger>
          <TabsTrigger value="categorias">Categorias</TabsTrigger>
        </TabsList>

        {shop && (
          <TabsContent value="sessao" className="mt-4">
            <CashSessionPanel shopId={shop.id} />
          </TabsContent>
        )}

        <TabsContent value="caixa" className="mt-4 space-y-4">
          <Card className="p-4">
            <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
              <Select
                value={form.kind}
                onValueChange={(v: "income" | "expense") => setForm({ ...form, kind: v })}
              >
                <SelectTrigger aria-label="Tipo do lançamento">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="income">Receita</SelectItem>
                  <SelectItem value="expense">Despesa</SelectItem>
                </SelectContent>
              </Select>
              <div>
                <CampoDeReais
                  id="financeiro-lancamento-valor"
                  placeholder="Valor (R$)"
                  aria-label="Valor do lançamento (R$)"
                  value={form.amount}
                  onValueChange={(texto) => setForm({ ...form, amount: texto })}
                />
              </div>
              <Select
                value={form.category_id}
                onValueChange={(v) => setForm({ ...form, category_id: v })}
              >
                <SelectTrigger aria-label="Categoria do lançamento">
                  <SelectValue placeholder="Categoria" />
                </SelectTrigger>
                <SelectContent>
                  {(cats.data ?? [])
                    .filter((c) => c.kind === form.kind)
                    .map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <Input
                placeholder="Descrição"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
              <Button onClick={() => addEntry.mutate()} disabled={addEntry.isPending}>
                {addEntry.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    <Plus className="h-4 w-4 mr-1" /> Lançar
                  </>
                )}
              </Button>
            </div>
          </Card>

          <Card className="p-0 overflow-hidden">
            {entries.isLoading && (
              <div className="p-6 text-center">
                <Loader2 className="h-4 w-4 animate-spin mx-auto" />
              </div>
            )}
            <div className="divide-y divide-border">
              {(entries.data ?? []).map((e) => (
                <div key={e.id} className="flex items-center gap-3 p-3">
                  <div className="text-xs text-muted-foreground w-24">
                    {formatDateBR(e.entry_date)}
                  </div>
                  <div className="flex-1">
                    <div className="font-medium">
                      {e.description || e.finance_categories?.name || "—"}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {e.finance_categories?.name ?? "Sem categoria"}
                    </div>
                  </div>
                  <div
                    className={`font-bold ${e.kind === "income" ? "text-status-sucesso-fg " : "text-status-faltou-fg "}`}
                  >
                    {e.kind === "income" ? "+" : "−"} {brl(e.amount_cents)}
                  </div>
                </div>
              ))}
              {entries.isSuccess && entries.data.length === 0 && (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  Nenhum lançamento neste mês.
                </div>
              )}
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="dre" className="mt-4">
          <Card className="p-4 space-y-2">
            {!entries.isSuccess ? (
              <div className="text-sm text-muted-foreground">
                {entries.isError ? "Lançamentos indisponíveis agora." : "Carregando…"}
              </div>
            ) : (
              dre.length === 0 && <div className="text-sm text-muted-foreground">Sem dados.</div>
            )}
            {dre.map((d, i) => (
              <div
                key={i}
                className="flex items-center justify-between py-1.5 border-b border-border last:border-0"
              >
                <div className="flex items-center gap-2">
                  {d.kind === "income" ? (
                    <TrendingUp className="h-4 w-4 text-status-sucesso-fg" />
                  ) : (
                    <TrendingDown className="h-4 w-4 text-status-faltou-fg" />
                  )}
                  <span>{d.name}</span>
                </div>
                <span
                  className={`font-semibold ${d.kind === "income" ? "text-status-sucesso-fg " : "text-status-faltou-fg "}`}
                >
                  {brl(d.total)}
                </span>
              </div>
            ))}
            <div className="pt-3 mt-3 border-t border-border flex justify-between font-bold">
              <span>Resultado</span>
              <span
                className={
                  !entries.isSuccess
                    ? ""
                    : totals.net >= 0
                      ? "text-status-sucesso-fg"
                      : "text-status-faltou-fg"
                }
              >
                {kpi(totals.net)}
              </span>
            </div>
          </Card>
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
    </div>
  );
}

/**
 * Centavos do valor digitado no caixa. Vazio NÃO vira R$ 0,00 (o fechamento gravaria uma
 * diferença igual ao esperado): pede o valor escrito. Ambíguo ou inválido também não grava.
 */
function brlInput(v: string, rotulo: string): number {
  const c = centavosDoCampo(v);
  if (c === null) throw new Error(`${rotulo}: informe o valor (0,00 se for zero).`);
  if (Number.isNaN(c)) throw new Error(`${rotulo}: ${AVISO_FORMATO_REAIS}`);
  return c;
}

function CashSessionPanel({ shopId }: { shopId: string }) {
  const qc = useQueryClient();
  const curFn = useServerFn(currentCashSession);
  const openFn = useServerFn(openCashSession);
  const closeFn = useServerFn(closeCashSession);

  const current = useQuery({
    queryKey: ["cash-session", shopId],
    queryFn: () => curFn({ data: { shopId } }),
  });

  // começam VAZIOS: abrir ou fechar sem digitar não grava R$ 0,00 (zero é "0,00", escrito)
  const [opening, setOpening] = useState("");
  const [closing, setClosing] = useState("");
  const [notes, setNotes] = useState("");

  const open = useMutation({
    mutationFn: () =>
      openFn({
        data: {
          shopId,
          openingAmountCents: brlInput(opening, "Valor de abertura"),
          notes: notes || undefined,
        },
      }),
    onSuccess: () => {
      toast.success("Caixa aberto");
      setNotes("");
      qc.invalidateQueries({ queryKey: ["cash-session", shopId] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const close = useMutation({
    mutationFn: (sessionId: string) =>
      closeFn({
        data: {
          sessionId,
          closingAmountCents: brlInput(closing, "Valor de fechamento"),
          notes: notes || undefined,
        },
      }),
    onSuccess: (r: { differenceCents: number | null }) => {
      if (r.differenceCents === null) {
        // o banco fechou, mas não devolveu o esperado: fechado, sem inventar R$ 0,00
        toast.warning(AVISO_FECHADO_SEM_VALORES);
      } else {
        toast.success(`Caixa fechado. Diferença: ${brl(r.differenceCents)}`);
      }
      setNotes("");
      qc.invalidateQueries({ queryKey: ["cash-session", shopId] });
    },
    onError: (e: Error) => {
      toast.error(mensagemDeErroParaTela(e));
      // a resposta pode ter se perdido depois de o banco fechar: relê o caixa
      // para a tela mostrar o estado real (PLANO-BRIZU 2.3f)
      void qc.invalidateQueries({ queryKey: ["cash-session", shopId] });
    },
  });

  // "Abrir caixa" só com a leitura concluída e sem sessão: pendente também espera
  if (current.isPending) return <Loader2 className="h-4 w-4 animate-spin" />;

  // Sem saber se há caixa aberto, não oferece "Abrir caixa": a dona abriria um
  // segundo caixa ou não acharia o "Fechar caixa" (PLANO-BRIZU 2.3).
  if (current.isError) {
    return (
      <Card role="alert" className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
        <span>Não foi possível conferir o caixa agora.</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void current.refetch()}
          disabled={current.isFetching}
        >
          Tentar de novo
        </Button>
      </Card>
    );
  }

  const sess = current.data;

  if (!sess) {
    return (
      <Card className="p-4 space-y-3">
        <div className="font-semibold flex items-center gap-2">
          <LockOpen className="h-4 w-4" /> Abrir caixa
        </div>
        <div className="grid grid-cols-1 md:grid-cols-[200px_1fr_auto] gap-2">
          <div>
            <Label htmlFor="financeiro-caixa-abertura">Valor abertura (R$)</Label>
            <CampoDeReais
              id="financeiro-caixa-abertura"
              value={opening}
              onValueChange={setOpening}
              dicaQuandoVazio="Digite o valor em caixa (0,00 se abre sem troco)."
            />
          </div>
          <div>
            <Label>Observações</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex items-end">
            <Button onClick={() => open.mutate()} disabled={open.isPending}>
              {open.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Abrir"}
            </Button>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-4 space-y-3">
      <div className="font-semibold flex items-center gap-2">
        <Lock className="h-4 w-4" /> Caixa aberto desde{" "}
        {new Date(sess.opened_at).toLocaleString("pt-BR")}
      </div>
      <div className="text-sm text-muted-foreground">
        Abertura: {brl(sess.opening_amount_cents ?? 0)}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-[200px_1fr_auto] gap-2">
        <div>
          <Label htmlFor="financeiro-caixa-fechamento">Valor fechamento (R$)</Label>
          <CampoDeReais
            id="financeiro-caixa-fechamento"
            value={closing}
            onValueChange={setClosing}
            dicaQuandoVazio="Digite o valor contado no caixa."
          />
        </div>
        <div>
          <Label>Observações</Label>
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <div className="flex items-end">
          <Button
            variant="destructive"
            onClick={() => close.mutate(sess.id)}
            disabled={close.isPending}
          >
            {close.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Fechar caixa"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
