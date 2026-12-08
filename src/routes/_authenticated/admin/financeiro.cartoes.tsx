import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CreditCard, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { rotuloMetodoPagamento } from "@/lib/metodo-pagamento";
import {
  dataValida,
  hojeNaLoja,
  inicioDoMes,
  inicioDoMesSeguinte,
  instanteNaLoja,
  somarDias,
} from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/financeiro/cartoes")({
  head: () => ({ meta: [{ title: "Pagamentos — Brizu" }] }),
  component: PaymentsPage,
});

function brl(cents: number) {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function PaymentsPage() {
  const { shop, loading: shopLoading } = useActiveShop({ kind: "admin" });

  // mês corrente NO RELÓGIO DA LOJA (antes: toISOString do navegador, que depois
  // das 21h em Brasília já é o dia seguinte em UTC)
  // um "hoje" só para as duas datas: na virada do mês o período não abrange dois meses
  const [hojeNaAbertura] = useState(() => hojeNaLoja());
  const [from, setFrom] = useState(() => inicioDoMes(hojeNaAbertura));
  const [to, setTo] = useState(() => somarDias(inicioDoMesSeguinte(hojeNaAbertura), -1));
  const periodoValido = dataValida(from) && dataValida(to) && from <= to;

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    enabled: !!shop?.id && periodoValido,
    queryKey: ["payments-by-method", shop?.id, from, to],
    // a leitura tem até 101 páginas: um erro no meio NÃO repete o laço inteiro
    // sozinho; a tela mostra o aviso com Tentar de novo (PLANO-BRIZU 2.3h)
    retry: false,
    queryFn: async ({ signal }) => {
      if (!shop?.id) return null;
      // Período em instantes da loja: de 00:00 do "De" até antes de 00:00 do dia
      // seguinte ao "Até" (antes, "T00:00:00" sem fuso era lido em UTC e
      // deslocava ~3 h). Em páginas, com ordem total, para o total não sair
      // menor quando o PostgREST corta a resposta (PLANO-BRIZU 2.3d).
      const inicio = instanteNaLoja(from, "00:00").toISOString();
      const fim = instanteNaLoja(somarDias(to, 1), "00:00").toISOString();
      // Paginação por CURSOR (closed_at, id), não por posição: uma comanda
      // fechada durante a leitura não desloca as páginas seguintes (nada é
      // repetido nem pulado). Para na página vazia; só é erro se ainda houver
      // dados depois de MAX_PAGINAS páginas.
      const PAGINA = 1000;
      const MAX_PAGINAS = 100;
      type Comanda = {
        id: string;
        total_cents: number | null;
        discount_cents: number | null;
        payment_method: string | null;
        closed_at: string | null;
      };
      // Teto de leitura ANCORADO NO BANCO (não no relógio do navegador): a 1ª
      // consulta pega a última comanda fechada do período neste instante, e
      // todas as páginas param nela. O total é o das comandas fechadas até o
      // começo da leitura; uma fechada no meio fica para a próxima leitura, em
      // vez de entrar pela metade (PLANO-BRIZU 2.3h). `signal` cancela as
      // páginas em voo quando o período muda ou a tela sai.
      // O teto é o PAR (closed_at, id), como o cursor: uma comanda fechada no
      // mesmo instante da última, depois da leitura do teto, fica de fora.
      const { data: ultimas, error: erroTeto } = await supabase
        .from("comandas")
        .select("closed_at,id")
        .eq("shop_id", shop.id)
        .eq("status", "closed")
        .gte("closed_at", inicio)
        .lt("closed_at", fim)
        .order("closed_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .abortSignal(signal);
      if (erroTeto) throw erroTeto;
      const ultimaDoPeriodo = ultimas?.[0] as { closed_at: string | null; id: string } | undefined;
      if (ultimaDoPeriodo && !ultimaDoPeriodo.closed_at)
        throw new Error("comanda fechada sem data de fechamento");
      const teto = ultimaDoPeriodo?.closed_at ?? null;
      const tetoId = ultimaDoPeriodo?.id ?? null;
      // id -> comanda: uma linha nunca conta duas vezes no total
      const comandas = new Map<string, Comanda>();
      let cursor: { closedAt: string; id: string } | null = null;
      for (let pagina = 0; teto !== null; pagina++) {
        let consulta = supabase
          .from("comandas")
          .select("id,total_cents,discount_cents,payment_method,closed_at,status")
          .eq("shop_id", shop.id)
          .eq("status", "closed")
          .gte("closed_at", inicio)
          .lt("closed_at", fim)
          .lte("closed_at", teto);
        if (cursor) {
          // closed_at >= cursor é o que o índice comandas_loja_fechadas_cursor_idx
          // usa para COMEÇAR a página no cursor (docs/deploy/indices-pos-deploy.sql);
          // o or só tira os empates do mesmo instante já lidos (id <= cursor)
          consulta = consulta
            .gte("closed_at", cursor.closedAt)
            .or(
              `closed_at.gt."${cursor.closedAt}",and(closed_at.eq."${cursor.closedAt}",id.gt.${cursor.id})`,
            );
        }
        const { data: lidas, error } = await consulta
          .order("closed_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(PAGINA)
          .abortSignal(signal);
        // erro vira estado de erro na tela, nunca "R$ 0,00 / nenhuma comanda"
        if (error) throw error;
        if (!lidas || lidas.length === 0) break;
        if (pagina >= MAX_PAGINAS) throw new Error("período com comandas demais; escolha um menor");
        for (const c of lidas as Comanda[]) {
          // empate com o teto: só até o id do teto (o lte do banco corta o
          // instante; o id fecha o par). Em ordem crescente essas linhas são as
          // últimas, então o cursor segue a página do banco até a vazia.
          if (c.closed_at === teto && tetoId !== null && c.id > tetoId) continue;
          comandas.set(c.id, c);
        }
        const ultima = lidas[lidas.length - 1] as Comanda;
        if (!ultima.closed_at) throw new Error("comanda fechada sem data de fechamento");
        cursor = { closedAt: ultima.closed_at, id: ultima.id };
      }

      const rows = [...comandas.values()];
      const byMethod = new Map<string, { count: number; total: number }>();
      let grandTotal = 0;
      for (const c of rows) {
        const m = rotuloMetodoPagamento(c.payment_method);
        const net = Math.max(0, (c.total_cents ?? 0) - (c.discount_cents ?? 0));
        const cur = byMethod.get(m) ?? { count: 0, total: 0 };
        cur.count += 1;
        cur.total += net;
        byMethod.set(m, cur);
        grandTotal += net;
      }
      return {
        rows,
        byMethod: [...byMethod.entries()].sort((a, b) => b[1].total - a[1].total),
        grandTotal,
      };
    },
  });

  if (!shop)
    return shopLoading ? (
      <div className="flex items-center gap-2 p-8 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
      </div>
    ) : (
      <div className="p-6 text-sm text-muted-foreground">Cadastre uma empresa primeiro.</div>
    );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <CreditCard className="h-6 w-6" /> Pagamentos
          </h1>
          <p className="text-sm text-muted-foreground">Comandas fechadas por método</p>
        </div>
        <div className="flex flex-wrap gap-2 items-end">
          <div>
            <Label htmlFor="pagamentos-de" className="text-xs">
              De
            </Label>
            <Input
              id="pagamentos-de"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="pagamentos-ate" className="text-xs">
              Até
            </Label>
            <Input
              id="pagamentos-ate"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
      </div>

      {!periodoValido ? (
        <p role="status" className="text-sm text-muted-foreground">
          {!dataValida(from) || !dataValida(to)
            ? "Preencha as datas “De” e “Até” para ver os pagamentos."
            : "Escolha um período válido: a data “De” não pode ser depois da data “Até”."}
        </p>
      ) : isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"
        >
          <span>Não foi possível carregar os pagamentos do período.</span>
          <Button size="sm" variant="outline" onClick={() => void refetch()} disabled={isFetching}>
            Tentar de novo
          </Button>
        </div>
      ) : isLoading || !data ? (
        <div className="flex items-center gap-2 p-8 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
        </div>
      ) : (
        <>
          <Card className="p-4">
            <div className="text-xs text-muted-foreground">Total recebido</div>
            <div className="text-3xl font-semibold mt-1">{brl(data.grandTotal)}</div>
            <div className="text-xs text-muted-foreground mt-1">
              {data.rows.length} comandas fechadas
            </div>
          </Card>

          <Card className="p-4">
            <h3 className="font-medium mb-3">Por método de pagamento</h3>
            {data.byMethod.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma comanda fechada no período.</p>
            ) : (
              <div className="space-y-2">
                {data.byMethod.map(([method, info]) => {
                  const pct = data.grandTotal > 0 ? (info.total / data.grandTotal) * 100 : 0;
                  return (
                    <div key={method} className="border-b pb-2 last:border-0">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline">{method}</Badge>
                          <span className="text-xs text-muted-foreground">
                            {info.count} comanda(s)
                          </span>
                        </div>
                        <div className="font-semibold">{brl(info.total)}</div>
                      </div>
                      <div className="h-2 bg-muted rounded mt-2 overflow-hidden">
                        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {pct.toFixed(1)}% do total
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
