import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { format } from "date-fns";

export const Route = createFileRoute("/_authenticated/professional/comissoes")({
  component: ProComissoes,
});

type Row = {
  id: string;
  amount: number;
  status: string;
  created_at: string;
  appointment_id: string | null;
};

function brl(n: number) {
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function ProComissoes() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user?.id || !shop?.id) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      const { data: pros } = await supabase.rpc("my_professional_records");
      const prof = (pros ?? []).find((p: { shop_id: string }) => p.shop_id === shop.id) ?? null;
      const profId = (prof as { id?: string } | null)?.id;
      if (!profId) {
        if (!cancelled) {
          setRows([]);
          setLoading(false);
        }
        return;
      }
      const { data } = await supabase
        .from("commissions")
        .select("id,amount,status,created_at,appointment_id")
        .eq("professional_id", profId)
        .order("created_at", { ascending: false })
        .limit(200);
      if (cancelled) return;
      setRows((data as Row[]) ?? []);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, shop?.id]);

  const pending = rows.filter((r) => r.status === "pending");
  const paid = rows.filter((r) => r.status === "paid");
  const totalPending = pending.reduce((s, r) => s + Number(r.amount), 0);
  const totalPaid = paid.reduce((s, r) => s + Number(r.amount), 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Minhas comissões</h1>
        <p className="text-sm text-muted-foreground">Visualize valores pendentes e pagos.</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card className="p-5">
          <div className="text-sm text-muted-foreground">Pendente</div>
          <div className="mt-2 text-2xl font-bold text-status-aviso-fg">{brl(totalPending)}</div>
          <div className="text-xs text-muted-foreground mt-1">{pending.length} lançamento(s)</div>
        </Card>
        <Card className="p-5">
          <div className="text-sm text-muted-foreground">Pago</div>
          <div className="mt-2 text-2xl font-bold text-status-sucesso-fg">{brl(totalPaid)}</div>
          <div className="text-xs text-muted-foreground mt-1">{paid.length} lançamento(s)</div>
        </Card>
      </div>

      <Card className="p-0 overflow-hidden">
        <div className="px-5 py-3 border-b text-sm font-medium">Histórico</div>
        {loading ? (
          <div className="p-6 text-sm text-muted-foreground">Carregando…</div>
        ) : rows.length === 0 ? (
          <div className="p-6 text-sm text-muted-foreground">
            Nenhuma comissão registrada ainda.
          </div>
        ) : (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="px-5 py-3 flex items-center justify-between">
                <div className="text-sm">
                  <div>{format(new Date(r.created_at), "dd/MM/yyyy HH:mm")}</div>
                  {r.appointment_id && (
                    <div className="text-xs text-muted-foreground">
                      Atendimento {r.appointment_id.slice(0, 8)}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-medium">{brl(Number(r.amount))}</span>
                  <Badge variant={r.status === "paid" ? "default" : "secondary"}>
                    {r.status === "paid" ? "Pago" : "Pendente"}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
