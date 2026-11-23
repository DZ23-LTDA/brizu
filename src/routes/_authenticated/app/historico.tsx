import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { formatDateBR, formatMoney, formatTimeBR } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/app/historico")({
  component: History,
});

type Row = {
  id: string;
  starts_at: string;
  price: number;
  status: string;
  service: { name: string } | null;
  professional: { name: string } | null;
};

function History() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    (async () => {
      const { data: clients } = await supabase.from("clients").select("id").eq("user_id", user.id);
      const ids = ((clients ?? []) as Array<{ id: string }>).map((c) => c.id);
      if (ids.length === 0) {
        setRows([]);
        setLoading(false);
        return;
      }
      const { data } = await supabase
        .from("appointments")
        .select(
          "id, starts_at, price, status, service:client_booked_services(name), professional:client_booked_professionals(name)",
        )
        .in("client_id", ids)
        .lt("starts_at", new Date().toISOString())
        .order("starts_at", { ascending: false })
        .limit(50);
      setRows((data ?? []) as unknown as Row[]);
      setLoading(false);
    })();
  }, [user]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Histórico</h1>
      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : rows.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">Sem histórico ainda.</Card>
      ) : (
        <div className="grid gap-2">
          {rows.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="font-medium">
                {r.service?.name ?? "Serviço"} · {r.professional?.name ?? ""}
              </div>
              <div className="text-sm text-muted-foreground">
                {formatDateBR(r.starts_at)} às {formatTimeBR(r.starts_at)} · {formatMoney(r.price)}{" "}
                · {r.status}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
