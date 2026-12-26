import type { Slot } from "@/lib/slots";

export type Periodo = "Manhã" | "Tarde" | "Noite";

const ORDEM: Periodo[] = ["Manhã", "Tarde", "Noite"];

/**
 * Período de um horário "HH:mm" (já no fuso da loja):
 * - Manhã: 06:00 a 11:59
 * - Tarde: 12:00 a 17:59
 * - Noite: 18:00 a 23:59 e também 00:00 a 05:59 (madrugada é o fim do dia de trabalho,
 *   não a manhã seguinte)
 * Rótulo fora do formato devolve null: quem chama mantém o horário sem período.
 */
export function periodoDoHorario(rotulo: string): Periodo | null {
  const m = /^(\d{2}):(\d{2})$/.exec(rotulo);
  if (!m) return null;
  const hora = Number(m[1]);
  const minuto = Number(m[2]);
  if (hora > 23 || minuto > 59) return null;
  if (hora >= 6 && hora < 12) return "Manhã";
  if (hora >= 12 && hora < 18) return "Tarde";
  return "Noite";
}

/** Agrupa os horários por período, na ordem Manhã, Tarde, Noite, sem grupos vazios. */
export function porPeriodo(slots: Slot[]): { periodo: Periodo | "Outros"; itens: Slot[] }[] {
  const grupos = new Map<Periodo | "Outros", Slot[]>();
  for (const s of slots) {
    const p = periodoDoHorario(s.label) ?? "Outros";
    const lista = grupos.get(p) ?? [];
    lista.push(s);
    grupos.set(p, lista);
  }
  return [...ORDEM, "Outros" as const]
    .filter((p) => (grupos.get(p)?.length ?? 0) > 0)
    .map((p) => ({ periodo: p, itens: grupos.get(p)! }));
}
