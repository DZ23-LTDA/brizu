import { EM_ABERTO } from "@/lib/estados-agendamento";
import { createFileRoute } from "@tanstack/react-router";
import { Card } from "@/components/ui/card";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

export const Route = createFileRoute("/_authenticated/professional/")({
  component: ProDashboard,
});

type Stats = {
  upcoming: number;
  commissionMonth: number;
  rating: number | null;
  todayCount: number;
};

function ProDashboard() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const [stats, setStats] = useState<Stats>({
    upcoming: 0,
    commissionMonth: 0,
    rating: null,
    todayCount: 0,
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user?.id || !shop?.id) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      // localizar profissional ligado ao user
      const { data: pros } = await supabase.rpc("my_professional_records");
      const prof = (pros ?? []).find((p: { shop_id: string }) => p.shop_id === shop.id) ?? null;
      const profId = (prof as { id?: string } | null)?.id;
      if (!profId) {
        if (!cancelled) {
          setStats({ upcoming: 0, commissionMonth: 0, rating: null, todayCount: 0 });
          setLoading(false);
        }
        return;
      }

      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString();

      const [{ count: upcoming }, { count: todayCount }, { data: comms }] = await Promise.all([
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("professional_id", profId)
          .gte("starts_at", now.toISOString())
          .in("status", [...EM_ABERTO]),
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("professional_id", profId)
          .gte("starts_at", todayStart)
          .lt("starts_at", todayEnd),
        supabase
          .from("commissions")
          .select("amount,status")
          .eq("professional_id", profId)
          .gte("created_at", monthStart),
      ]);

      const commissionMonth = ((comms ?? []) as Array<{ amount: number }>).reduce(
        (s, c) => s + Number(c.amount ?? 0),
        0,
      );

      if (cancelled) return;
      setStats({
        upcoming: upcoming ?? 0,
        commissionMonth,
        rating: null,
        todayCount: todayCount ?? 0,
      });
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, shop?.id]);

  const cards = [
    { label: "Hoje", value: loading ? "…" : String(stats.todayCount) },
    { label: "Próximos atendimentos", value: loading ? "…" : String(stats.upcoming) },
    {
      label: "Comissão do mês",
      value: loading
        ? "…"
        : stats.commissionMonth.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }),
    },
    { label: "Data", value: format(new Date(), "dd 'de' MMM", { locale: ptBR }) },
  ];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Meu painel</h1>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((s) => (
          <Card key={s.label} className="p-5">
            <div className="text-sm text-muted-foreground">{s.label}</div>
            <div className="mt-2 text-2xl font-bold">{s.value}</div>
          </Card>
        ))}
      </div>
    </div>
  );
}
