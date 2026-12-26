// Sprint 3.1 — Month overview: heatmap of appointments per day.
import {
  FUSO_PLATAFORMA,
  diaDaSemana,
  diaNaLoja,
  inicioDoMesSeguinte,
  somarDias,
} from "@/lib/shop-clock";
import { useMemo } from "react";
import { Card } from "@/components/ui/card";

type ApptLite = { starts_at: string; status: string };

export function MonthView({
  mesISO,
  appointments,
  onSelectDay,
  fuso = FUSO_PLATAFORMA,
}: {
  /** primeiro dia do mês, como data pura ("2026-12-01") */
  mesISO: string;
  appointments: ApptLite[];
  onSelectDay: (iso: string) => void;
  /** Fuso da loja (shops.timezone): em que dia cai cada agendamento. */
  fuso?: string;
}) {
  // células como datas puras ("AAAA-MM-DD"), no mesmo calendário da consulta e
  // do agrupamento (diaNaLoja): com o navegador em outro fuso a grade não
  // desloca o mês nem a coluna do dia da semana (PLANO-BRIZU 2.3g)
  const grid = useMemo(() => {
    const cells: Array<string | null> = [];
    for (let i = 0; i < diaDaSemana(mesISO); i++) cells.push(null);
    const fim = inicioDoMesSeguinte(mesISO);
    for (let dia = mesISO; dia < fim; dia = somarDias(dia, 1)) cells.push(dia);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [mesISO]);

  const byDay = useMemo(() => {
    const map = new Map<string, { total: number; noShow: number; done: number }>();
    for (const a of appointments) {
      // dia do agendamento no relógio da loja (o texto UTC muda de dia depois das 21h)
      const key = diaNaLoja(a.starts_at, fuso);
      const e = map.get(key) ?? { total: 0, noShow: 0, done: 0 };
      e.total++;
      if (a.status === "no_show") e.noShow++;
      if (a.status === "completed") e.done++;
      map.set(key, e);
    }
    return map;
  }, [appointments, fuso]);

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
        {grid.map((iso, i) => {
          if (!iso) return <div key={i} className="aspect-square" />;
          const numero = Number(iso.slice(8, 10));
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
              aria-label={`Dia ${numero}: ${resumo}`}
              className="aspect-square min-w-0 overflow-hidden rounded-md border border-border p-1 text-left hover:ring-2 hover:ring-primary transition"
              style={{
                background:
                  intensity > 0 ? `hsl(var(--primary) / ${0.1 + intensity * 0.4})` : "transparent",
              }}
            >
              <div className="text-xs font-semibold">{numero}</div>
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
