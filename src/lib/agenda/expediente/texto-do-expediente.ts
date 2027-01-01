import { situacaoDoDia } from "@/lib/agenda/expediente/horario-valido";

/**
 * O que a Sofia fala do expediente de um dia (F20): fechado; expediente que passa da meia-noite diz que fecha de
 * madrugada, no dia seguinte (não o intervalo solto 18:00–02:00); abertura igual ao fechamento não diz quando
 * fecha, então manda confirmar com a loja em vez de inventar o horário.
 */
export function textoDoExpediente(
  h: {
    opens_at: string | null;
    closes_at: string | null;
    break_start: string | null;
    break_end: string | null;
    closed: boolean;
  },
  nomeDoDia: string,
): string {
  const situacao = situacaoDoDia(h);
  if (situacao.tipo === "fechado") return `${nomeDoDia}: fechado`;
  if (situacao.tipo === "duracao_zero")
    return `${nomeDoDia}: horário a confirmar com o estabelecimento`;
  const intervalo = h.break_start ? ` (intervalo ${h.break_start}–${h.break_end})` : "";
  if (situacao.tipo === "vira_o_dia") {
    return `${nomeDoDia}: ${h.opens_at}–${h.closes_at} (fecha de madrugada, no dia seguinte)${intervalo}`;
  }
  return `${nomeDoDia}: ${h.opens_at ?? "?"}–${h.closes_at ?? "?"}${intervalo}`;
}
