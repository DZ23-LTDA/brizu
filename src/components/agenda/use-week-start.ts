import { useState } from "react";
import { addDays, startOfWeek } from "date-fns";

/**
 * Extraído do arquivo do componente para satisfazer
 * `react-refresh/only-export-components`: um arquivo de componente que também
 * exporta função/constante derruba o Fast Refresh do módulo inteiro.
 */
export function useWeekStart() {
  const [d, setD] = useState<Date>(() => startOfWeek(new Date()));
  return {
    weekStart: d,
    prev: () => setD(addDays(d, -7)),
    next: () => setD(addDays(d, 7)),
    today: () => setD(startOfWeek(new Date())),
    label: `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })} – ${addDays(d, 6).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })}`,
  };
}
