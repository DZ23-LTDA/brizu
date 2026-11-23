import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, CheckCheck, Percent } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatMoney } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/admin/comissoes")({
  component: ComissoesPage,
});

type Commission = {
  id: string;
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

function ComissoesPage() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState<string | null>(null);
  const [rows, setRows] = useState<Commission[]>([]);

  const reload = useCallback(async () => {
    if (!shop) return;
    setLoading(true);
    const { data, error } = await supabase
      .from("commissions")
      .select("*, professionals(name)")
      .eq("shop_id", shop.id)
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) toast.error(error.message);
    setRows((data ?? []) as unknown as Commission[]);
    setLoading(false);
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

  async function payAll(g: Group) {
    if (g.pending.length === 0) return;
    if (
      !confirm(
        `Pagar ${g.pending.length} comissão(ões) de ${g.name} totalizando ${formatMoney(g.totalPending)}?`,
      )
    )
      return;

    setPaying(g.professionalId ?? "_null");
    const ids = g.pending.map((c) => c.id);
    const { error } = await supabase
      .from("commissions")
      .update({ status: "paid", paid_at: new Date().toISOString() })
      .in("id", ids);
    setPaying(null);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(`${g.pending.length} comissões pagas`);
    reload();
  }

  async function payOne(id: string) {
    setPaying(id);
    const { error } = await supabase
      .from("commissions")
      .update({ status: "paid", paid_at: new Date().toISOString() })
      .eq("id", id);
    setPaying(null);
    if (error) {
      toast.error(error.message);
      return;
    }
    reload();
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

      {loading ? (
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
                      onClick={() => payAll(g)}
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
    </div>
  );
}
