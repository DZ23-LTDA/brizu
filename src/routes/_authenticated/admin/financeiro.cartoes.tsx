import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CreditCard, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_authenticated/admin/financeiro/cartoes")({
  head: () => ({ meta: [{ title: "Pagamentos — DZ23" }] }),
  component: PaymentsPage,
});

function brl(cents: number) {
  return `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function PaymentsPage() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);

  const today = new Date();
  const firstDay = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().slice(0, 10);
  const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0).toISOString().slice(0, 10);
  const [from, setFrom] = useState(firstDay);
  const [to, setTo] = useState(lastDay);

  const { data, isLoading } = useQuery({
    enabled: !!shop?.id,
    queryKey: ["payments-by-method", shop?.id, from, to],
    queryFn: async () => {
      if (!shop?.id) return null;
      const { data: comandas } = await supabase
        .from("comandas")
        .select("id,total_cents,discount_cents,payment_method,closed_at,status")
        .eq("shop_id", shop.id)
        .eq("status", "closed")
        .gte("closed_at", from + "T00:00:00")
        .lte("closed_at", to + "T23:59:59");

      const rows = comandas ?? [];
      const byMethod = new Map<string, { count: number; total: number }>();
      let grandTotal = 0;
      for (const c of rows) {
        const m = c.payment_method ?? "não informado";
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
    return (
      <div className="p-6 text-sm text-muted-foreground">Cadastre uma barbearia primeiro.</div>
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
        <div className="flex gap-2 items-end">
          <div>
            <Label className="text-xs">De</Label>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">Até</Label>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
      </div>

      {isLoading || !data ? (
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
                          <Badge variant="outline" className="capitalize">
                            {method}
                          </Badge>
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
