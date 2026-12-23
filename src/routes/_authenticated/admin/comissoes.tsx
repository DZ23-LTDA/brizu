import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, CheckCheck, Percent } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatMoney } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/admin/comissoes")({
  component: ComissoesPage,
});

type Commission = {
  id: string;
  shop_id: string;
  professional_id: string | null;
  amount: number;
  status: string;
  paid_at: string | null;
  created_at: string;
  professionals?: { name: string } | null;
};

type Group = {
  professionalId: string | null;
  name: string;
  pending: Commission[];
  paid: Commission[];
  totalPending: number;
  totalPaid: number;
};

const SEM_COMISSOES: Commission[] = [];

function ComissoesPage() {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState<string | null>(null);
  const [pagarTodas, setPagarTodas] = useState<Group | null>(null);
  // trocar de loja fecha a confirmação: ela era do grupo da loja anterior
  useEffect(() => {
    setPagarTodas(null);
  }, [shop?.id]);
  // as linhas ficam junto da loja que as carregou: na troca A→B nada da A é
  // exibido nem clicável, nem no intervalo antes da carga da B (derivado no render)
  const [carga, setCarga] = useState<{ loja: string | null; linhas: Commission[] }>({
    loja: null,
    linhas: [],
  });
  const lojaEmVigor = shop?.id ?? null;
  const rows = useMemo(
    () => (carga.loja !== null && carga.loja === lojaEmVigor ? carga.linhas : SEM_COMISSOES),
    [carga, lojaEmVigor],
  );

  // só a carga mais recente grava: na troca A→B as linhas da A somem na hora e
  // uma resposta atrasada da A não volta a aparecer (nem fica clicável na B)
  const geracaoRef = useRef(0);
  // loja em vigor AGORA: um reload() antigo (ex.: chamado ao fim de um pagamento
  // que terminou depois da troca) carrega a loja anterior e sai sem tocar em nada
  const lojaAtualRef = useRef<string | null>(null);
  lojaAtualRef.current = shop?.id ?? null;
  const reload = useCallback(async () => {
    if ((shop?.id ?? null) !== lojaAtualRef.current) return;
    const geracao = ++geracaoRef.current;
    if (!shop) {
      setCarga({ loja: null, linhas: [] });
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from("commissions")
        .select("*, professionals(name)")
        .eq("shop_id", shop.id)
        .order("created_at", { ascending: false })
        .limit(500);
      if (geracao !== geracaoRef.current || shop.id !== lojaAtualRef.current) return;
      if (error) toast.error(mensagemDeErroParaTela(error));
      setCarga({ loja: shop.id, linhas: (data ?? []) as unknown as Commission[] });
    } catch {
      if (geracao !== geracaoRef.current) return;
      toast.error("Não foi possível carregar as comissões.");
    } finally {
      if (geracao === geracaoRef.current) setLoading(false);
    }
  }, [shop]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const groups = useMemo<Group[]>(() => {
    const map = new Map<string, Group>();
    for (const c of rows) {
      const key = c.professional_id ?? "_null";
      let g = map.get(key);
      if (!g) {
        g = {
          professionalId: c.professional_id,
          name: c.professionals?.name ?? "Sem profissional",
          pending: [],
          paid: [],
          totalPending: 0,
          totalPaid: 0,
        };
        map.set(key, g);
      }
      if (c.status === "pending") {
        g.pending.push(c);
        g.totalPending += Number(c.amount);
      } else if (c.status === "paid") {
        g.paid.push(c);
        g.totalPaid += Number(c.amount);
      }
    }
    return [...map.values()].sort((a, b) => b.totalPending - a.totalPending);
  }, [rows]);

  // `pagar` avisa por conta própria o que deu certo e o que falhou (toast) e recarrega a lista.
  // Sem nenhuma comissão paga, o diálogo de confirmação continua aberto com o aviso, para tentar de novo
  async function payAll(g: Group) {
    if (!shop || g.pending.length === 0) return;

    const pagas = await pagar(
      g.pending.map((c) => c.id),
      g.professionalId ?? "_null",
    );
    if (pagas === 0) {
      throw new ErroComMensagemPronta(
        "Nenhuma comissão foi registrada como paga. Confira a lista e tente de novo.",
      );
    }
  }

  async function payOne(id: string) {
    await pagar([id], id);
  }

  /**
   * Paga pela RPC `dz23_pay_commissions`, o único caminho autorizado: o papel
   * `authenticated` não tem UPDATE em `commissions` (só SELECT), então o UPDATE
   * direto que a tela fazia antes sempre falhava. A RPC trava as linhas, confere
   * o dono da loja, recusa comissão cancelada e preserva o `paid_at` de quem já
   * estava pago. A tela só manda ids das linhas da loja atual.
   *
   * Pendência no banco (registrada): a RPC também aceita o super_admin global em
   * qualquer loja. Isso já vale para quem a chamar direto; corrigir é migração.
   */
  async function pagar(ids: string[], chave: string): Promise<number> {
    if (!shop || ids.length === 0) return 0;
    const daLojaAtual = new Set(rows.filter((r) => r.shop_id === shop.id).map((r) => r.id));
    if (!ids.every((id) => daLojaAtual.has(id))) {
      toast.error("A lista mudou de loja. Confira e tente de novo.");
      void reload();
      return 0;
    }
    setPaying(chave);
    let resposta: { data: unknown[] | null; error: { message: string } | null };
    try {
      resposta = await supabase.rpc("dz23_pay_commissions", { _commission_ids: ids });
    } catch {
      // rede caiu: o botão volta e a lista recarrega para mostrar o estado real
      toast.error("Não foi possível falar com o servidor. Confira a lista e tente de novo.");
      return 0;
    } finally {
      setPaying(null);
      void reload();
    }
    const { data, error } = resposta;
    if (error) {
      toast.error(
        mensagemDeErroParaTela(error, "Não foi possível pagar as comissões. Tente de novo."),
      );
      return 0;
    }
    // a RPC devolve as selecionadas, inclusive as que outra sessão já tinha pago;
    // por isso o aviso não conta — a lista recarregada mostra o estado real
    const pagas = data?.length ?? 0;
    if (pagas > 0) toast.success("Pagamento registrado. A lista foi atualizada.");
    return pagas;
  }

  const totalPendingAll = groups.reduce((a, g) => a + g.totalPending, 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold">Comissões</h1>
        <p className="text-sm text-muted-foreground">
          Comissões agrupadas por profissional. Total pendente:{" "}
          <span className="font-medium text-foreground">{formatMoney(totalPendingAll)}</span>
        </p>
      </div>

      {loading || lendoLoja ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : groups.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Nenhuma comissão registrada ainda.
        </Card>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => {
            const key = g.professionalId ?? "_null";
            const isPaying = paying === key;
            return (
              <Card key={key} className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Percent className="h-4 w-4 text-primary" />
                    <span className="font-semibold">{g.name}</span>
                    <Badge variant="secondary">{g.pending.length} pendente(s)</Badge>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-sm text-right">
                      <div className="text-muted-foreground text-xs">Pendente</div>
                      <div className="font-semibold">{formatMoney(g.totalPending)}</div>
                    </div>
                    <Button
                      size="sm"
                      onClick={() => setPagarTodas(g)}
                      disabled={g.pending.length === 0 || isPaying}
                    >
                      {isPaying ? (
                        <Loader2 className="h-4 w-4 animate-spin mr-1" />
                      ) : (
                        <CheckCheck className="h-4 w-4 mr-1" />
                      )}
                      Pagar tudo
                    </Button>
                  </div>
                </div>

                <Tabs defaultValue="pending">
                  <TabsList>
                    <TabsTrigger value="pending">Pendentes ({g.pending.length})</TabsTrigger>
                    <TabsTrigger value="paid">Pagas ({g.paid.length})</TabsTrigger>
                  </TabsList>
                  <TabsContent value="pending" className="space-y-1">
                    {g.pending.length === 0 ? (
                      <p className="text-sm text-muted-foreground py-2">Sem pendências.</p>
                    ) : (
                      g.pending.map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between text-sm py-1 border-b border-border last:border-0"
                        >
                          <span className="text-muted-foreground">
                            {new Date(c.created_at).toLocaleDateString("pt-BR")}
                          </span>
                          <div className="flex items-center gap-3">
                            <span className="font-medium">{formatMoney(Number(c.amount))}</span>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => payOne(c.id)}
                              disabled={paying === c.id}
                            >
                              Pagar
                            </Button>
                          </div>
                        </div>
                      ))
                    )}
                  </TabsContent>
                  <TabsContent value="paid" className="space-y-1">
                    {g.paid.length === 0 ? (
                      <p className="text-sm text-muted-foreground py-2">Nenhuma paga.</p>
                    ) : (
                      g.paid.slice(0, 20).map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between text-sm py-1 border-b border-border last:border-0"
                        >
                          <span className="text-muted-foreground">
                            {c.paid_at ? new Date(c.paid_at).toLocaleDateString("pt-BR") : "—"}
                          </span>
                          <span className="font-medium">{formatMoney(Number(c.amount))}</span>
                        </div>
                      ))
                    )}
                  </TabsContent>
                </Tabs>
              </Card>
            );
          })}
        </div>
      )}
      <ConfirmarAcao
        aberto={pagarTodas !== null}
        onFechar={() => setPagarTodas(null)}
        titulo="Pagar as comissões pendentes?"
        descricao={
          pagarTodas &&
          `${pagarTodas.pending.length === 1 ? "Vai passar a constar como paga 1 comissão" : `Vão passar a constar como pagas ${pagarTodas.pending.length} comissões`} de ${pagarTodas.name}, no total de ${formatMoney(pagarTodas.totalPending)}.`
        }
        rotuloConfirmar="Registrar pagamento"
        destrutiva={false}
        onConfirmar={() => (pagarTodas ? payAll(pagarTodas) : undefined)}
      />
    </div>
  );
}
