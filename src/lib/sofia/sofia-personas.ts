/** Personas do chat interno: a tela oferece estas e o servidor só aceita estas. */
export const PERSONAS_DA_SOFIA = [
  { id: "default", label: "Padrão" },
  { id: "reception", label: "Recepção" },
  { id: "finance", label: "Financeiro" },
  { id: "marketing", label: "Marketing" },
  { id: "growth", label: "Crescimento" },
  { id: "operations", label: "Operações" },
] as const;

/** Persona pedida pela tela; fora da lista vira a padrão (o texto nunca entra na instrução). */
export const personaDaLista = (pedida: unknown): string =>
  PERSONAS_DA_SOFIA.find((p) => p.id === pedida)?.id ?? "default";
