import { useEffect, useState } from "react";
import { Users, CalendarCheck2, Scissors, Star, Award } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";

type Kpi = {
  years_in_business: number;
  clients_served: number;
  appointments_completed: number;
  active_professionals: number;
  reviews_count: number;
  avg_rating: number;
};

export function ShopKPIs({ shopId }: { shopId: string }) {
  const [kpi, setKpi] = useState<Kpi | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = (await supabase
        .from("shop_public_kpis" as never)
        .select(
          "years_in_business,clients_served,appointments_completed,active_professionals,reviews_count,avg_rating",
        )
        .eq("shop_id", shopId)
        .maybeSingle()) as { data: Kpi | null };
      if (!cancelled) setKpi(data);
    })();
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  if (!kpi) return null;

  const items: Array<{ icon: typeof Users; label: string; value: string }> = [
    { icon: Users, label: "Clientes atendidos", value: fmt(kpi.clients_served) },
    { icon: CalendarCheck2, label: "Atendimentos", value: fmt(kpi.appointments_completed) },
    { icon: Scissors, label: "Profissionais", value: fmt(kpi.active_professionals) },
    { icon: Star, label: "Avaliações", value: fmt(kpi.reviews_count) },
  ];
  if (kpi.years_in_business > 0) {
    items.unshift({
      icon: Award,
      label: kpi.years_in_business === 1 ? "ano de mercado" : "anos de mercado",
      value: String(kpi.years_in_business),
    });
  }

  return (
    <Card className="p-4">
      <h3 className="font-semibold mb-3 text-sm">Resultados em números</h3>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {items.slice(0, 4).map((it) => {
          const Icon = it.icon;
          return (
            <div key={it.label} className="text-center">
              <Icon className="h-4 w-4 mx-auto text-muted-foreground" aria-hidden />
              <div className="mt-1 text-lg font-bold leading-none">{it.value}</div>
              <div className="text-[11px] text-muted-foreground mt-1 leading-tight">{it.label}</div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function fmt(n: number): string {
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "") + "k";
  return String(n);
}
