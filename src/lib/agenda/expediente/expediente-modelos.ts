import { horarioDoDiaValido } from "@/lib/agenda/expediente/horario-valido";

/**
 * Modelos prontos de horário de funcionamento para o assistente de
 * configuração. 0 = domingo … 6 = sábado. Cada dia é aberto (com horário e
 * intervalo opcional) ou fechado. Ajuste fino depois em /admin/funcionamento.
 */
export type DiaExpediente = {
  weekday: number;
  closed: boolean;
  opens_at: string | null;
  closes_at: string | null;
  break_start: string | null;
  break_end: string | null;
};

export type ModeloExpedienteId = "comercial" | "seg-sab" | "ter-sab" | "todos-os-dias";

export type ModeloExpediente = {
  id: ModeloExpedienteId;
  nome: string;
  resumo: string;
  dias: readonly DiaExpediente[];
};

function dia(weekday: number, abre: string | null, fecha: string | null): DiaExpediente {
  const aberto = Boolean(abre && fecha);
  return {
    weekday,
    closed: !aberto,
    opens_at: aberto ? abre : null,
    closes_at: aberto ? fecha : null,
    break_start: null,
    break_end: null,
  };
}

export const MODELOS_EXPEDIENTE: readonly ModeloExpediente[] = [
  {
    id: "seg-sab",
    nome: "Segunda a sábado",
    resumo: "Seg a sex 9h às 19h · sáb 9h às 15h",
    dias: [
      dia(0, null, null),
      dia(1, "09:00", "19:00"),
      dia(2, "09:00", "19:00"),
      dia(3, "09:00", "19:00"),
      dia(4, "09:00", "19:00"),
      dia(5, "09:00", "19:00"),
      dia(6, "09:00", "15:00"),
    ],
  },
  {
    id: "ter-sab",
    nome: "Terça a sábado",
    resumo: "Ter a sáb 9h às 20h · fecha domingo e segunda",
    dias: [
      dia(0, null, null),
      dia(1, null, null),
      dia(2, "09:00", "20:00"),
      dia(3, "09:00", "20:00"),
      dia(4, "09:00", "20:00"),
      dia(5, "09:00", "20:00"),
      dia(6, "09:00", "20:00"),
    ],
  },
  {
    id: "comercial",
    nome: "Horário comercial",
    resumo: "Seg a sex 8h às 18h · fecha fim de semana",
    dias: [
      dia(0, null, null),
      dia(1, "08:00", "18:00"),
      dia(2, "08:00", "18:00"),
      dia(3, "08:00", "18:00"),
      dia(4, "08:00", "18:00"),
      dia(5, "08:00", "18:00"),
      dia(6, null, null),
    ],
  },
  {
    id: "todos-os-dias",
    nome: "Todos os dias",
    resumo: "Seg a sáb 9h às 21h · dom 10h às 16h",
    dias: [
      dia(0, "10:00", "16:00"),
      dia(1, "09:00", "21:00"),
      dia(2, "09:00", "21:00"),
      dia(3, "09:00", "21:00"),
      dia(4, "09:00", "21:00"),
      dia(5, "09:00", "21:00"),
      dia(6, "09:00", "21:00"),
    ],
  },
];

export function modeloExpediente(id: string): ModeloExpediente | undefined {
  return MODELOS_EXPEDIENTE.find((m) => m.id === id);
}

/**
 * As linhas de `business_hours` de um modelo, depois de passarem pela regra única do horário (F20): um modelo
 * com um dia de abertura igual ao fechamento nunca é gravado.
 */
export function linhasDoModelo(
  shopId: string,
  modelo: ModeloExpediente,
): Array<DiaExpediente & { shop_id: string }> {
  const linhas = modelo.dias.map((d) => ({ shop_id: shopId, ...d }));
  if (linhas.some((l) => !horarioDoDiaValido(l))) throw new Error("Modelo de horário inválido.");
  return linhas;
}
