import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Calendar } from "@/components/ui/calendar";
import { Badge } from "@/components/ui/badge";
import { Clock, Users } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { getPublicAvailability } from "@/lib/availability.functions";
import { TimelineLegend } from "./timeline-day";
import type { TimelineAppt } from "./timeline-day";

type WaitingItem = {
  id: string;
  window_start: string | null;
  notes: string | null;
  client: { name: string | null } | null;
};

export function AgendaSidePanel({
  shopId,
  date,
  setDate,
  appointments: _appointments,
}: {
  shopId: string | undefined;
  date: string;
  setDate: (d: string) => void;
  appointments: TimelineAppt[];
}) {
  const selected = new Date(`${date}T00:00:00`);
  const [waiting, setWaiting] = useState<WaitingItem[]>([]);
  const [free, setFree] = useState<string[]>([]);
  const availabilityFn = useServerFn(getPublicAvailability);

  useEffect(() => {
    if (!shopId) return;
    (async () => {
      const { data } = await supabase
        .from("barber_waiting_list")
        .select("id, window_start, notes, client:clients(name)")
        .eq("shop_id", shopId)
        .eq("status", "waiting")
        .order("created_at", { ascending: true })
        .limit(20);
      setWaiting((data ?? []) as unknown as WaitingItem[]);
    })();
  }, [shopId, date]);

  // Free slots: usa o motor único de disponibilidade (respeita business_hours real).
  useEffect(() => {
    if (!shopId) {
      setFree([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await availabilityFn({ data: { shopId, dateISO: date } });
        if (cancelled) return;
        const uniq = Array.from(new Set(res.slots.map((s) => s.label))).sort();
        setFree(uniq);
      } catch {
        if (!cancelled) setFree([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shopId, date, availabilityFn]);

  return (
    <div className="space-y-4">
      <Card className="p-2">
        <Calendar
          mode="single"
          selected={selected}
          onSelect={(d) => {
            if (d) setDate(d.toISOString().slice(0, 10));
          }}
          className="pointer-events-auto"
        />
      </Card>

      <Card className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <Clock className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-semibold text-sm">Horários disponíveis</h3>
        </div>
        {free.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nenhum horário livre.</p>
        ) : (
          <div className="flex flex-wrap gap-1">
            {free.slice(0, 18).map((t) => (
              <Badge key={t} variant="outline" className="text-xs">
                {t}
              </Badge>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-4">
        <div className="flex items-center gap-2 mb-3">
          <Users className="h-4 w-4 text-muted-foreground" />
          <h3 className="font-semibold text-sm">Lista de espera</h3>
        </div>
        {waiting.length === 0 ? (
          <p className="text-xs text-muted-foreground">Lista vazia.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {waiting.map((w) => (
              <li key={w.id} className="border-b border-border/50 pb-2 last:border-0">
                <div className="font-medium">{w.client?.name ?? "Cliente"}</div>
                {w.window_start && (
                  <div className="text-xs text-muted-foreground">
                    Preferência: {new Date(w.window_start).toLocaleDateString("pt-BR")}
                  </div>
                )}
                {w.notes && <div className="text-xs text-muted-foreground">{w.notes}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-4">
        <h3 className="font-semibold text-sm mb-3">Legenda</h3>
        <TimelineLegend />
      </Card>
    </div>
  );
}
