import { Button } from "@/components/ui/button";

/** períodos do seletor do Início (F14a) */
export const PERIODOS = [7, 30, 90] as const;
export type Periodo = (typeof PERIODOS)[number];

/**
 * Seletor de período dos indicadores do Início (F14a): botões de alternância
 * com aria-pressed; vale para faltas, faturamento e "Sinal e faltas".
 */
export function SeletorDePeriodo({
  valor,
  onMudar,
}: {
  valor: Periodo;
  onMudar: (p: Periodo) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Período dos indicadores"
      className="inline-flex rounded-lg border border-border bg-muted/40 p-1"
    >
      {PERIODOS.map((p) => (
        <Button
          key={p}
          type="button"
          size="sm"
          variant={valor === p ? "default" : "ghost"}
          aria-pressed={valor === p}
          onClick={() => onMudar(p)}
        >
          {p} dias
        </Button>
      ))}
    </div>
  );
}
