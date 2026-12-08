// Sprint 3.1 — Month overview: heatmap of appointments per day.
import { diaNaLoja } from "@/lib/shop-clock";
import { useMemo } from "react";
import { Card } from "@/components/ui/card";

type ApptLite = { starts_at: string; status: string };

function startOfMonth(d: Date): Date {
  const r = new Date(d);
  r.setDate(1);
  r.setHours(0, 0, 0, 0);
  return r;
}

export function MonthView({
  monthDate,
  appointments,
  onSelectDay,
}: {
  monthDate: Date;
  appointments: ApptLite[];
  onSelectDay: (iso: string) => void;
}) {
  const grid = useMemo(() => {
    const first = startOfMonth(monthDate);
    const firstDow = first.getDay();
    const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const cells: Array<Date | null> = [];
    for (let i = 0; i < firstDow; i++) cells.push(null);
    for (let i = 1; i <= daysInMonth; i++) {
      cells.push(new Date(first.getFullYear(), first.getMonth(), i));
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [monthDate]);

  const byDay = useMemo(() => {
    const map = new Map<string, { total: number; noShow: number; done: number }>();
    for (const a of appointments) {
      // dia do agendamento no relógio da loja (o texto UTC muda de dia depois das 21h)
      const key = diaNaLoja(a.starts_at);
      const e = map.get(key) ?? { total: 0, noShow: 0, done: 0 };
      e.total++;
      if (a.status === "no_show") e.noShow++;
      if (a.status === "completed") e.done++;
      map.set(key, e);
    }
    return map;
  }, [appointments]);

  return (
    <Card className="p-3">
      <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground mb-1">
        {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((d) => (
          <div key={d} className="py-1 font-medium">
            {d}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {grid.map((day, i) => {
          if (!day) return <div key={i} className="aspect-square" />;
          // a célula é uma data de calendário local: monta o ISO pelas partes locais
          const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
          const stats = byDay.get(iso);
          const intensity = stats ? Math.min(1, stats.total / 8) : 0;
          const resumo = stats
            ? `${stats.total} ${stats.total === 1 ? "agendamento" : "agendamentos"}` +
              (stats.noShow > 0
                ? `, ${stats.noShow} ${stats.noShow === 1 ? "falta" : "faltas"}`
                : "")
            : "sem agendamentos";
          return (
            <button
              key={i}
              type="button"
              onClick={() => onSelectDay(iso)}
              aria-label={`Dia ${day.getDate()}: ${resumo}`}
              className="aspect-square min-w-0 overflow-hidden rounded-md border border-border p-1 text-left hover:ring-2 hover:ring-primary transition"
              style={{
                background:
                  intensity > 0 ? `hsl(var(--primary) / ${0.1 + intensity * 0.4})` : "transparent",
              }}
            >
              <div className="text-xs font-semibold">{day.getDate()}</div>
              {stats && (
                <div className="text-xs text-muted-foreground leading-tight">
                  {/* no celular a célula tem ~47 px: só o número; o texto cabe do sm para cima */}
                  <span className="sm:hidden">{stats.total}</span>
                  <span className="hidden sm:inline">{stats.total} agend.</span>
                  {stats.noShow > 0 && (
                    <span className="hidden text-destructive sm:inline">
                      , {stats.noShow} faltas
                    </span>
                  )}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </Card>
  );
}
