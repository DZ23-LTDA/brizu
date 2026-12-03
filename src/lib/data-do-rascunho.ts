/**
 * Data salva no rascunho do agendamento ("AAAA-MM-DD") convertida para Date
 * local, só se existir no calendário. "2026-02-31" não existe (o Date
 * normalizaria para 3 de março): devolve null e o rascunho perde a data.
 */
export function dataDoRascunho(valor: unknown): Date | null {
  // Vem do armazenamento do navegador: pode ser qualquer coisa (versão antiga,
  // edição manual). Só texto entra.
  if (typeof valor !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!m) return null;
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(ano, mes - 1, dia);
  return d.getFullYear() === ano && d.getMonth() === mes - 1 && d.getDate() === dia ? d : null;
}

/**
 * A data do rascunho não serve? (inexistente no calendário ou dia em que a
 * loja não abre). Regra ÚNICA usada pelo carregamento e pelos dois caminhos de
 * login do agendamento, para nenhum deles promover a etapa final com data ruim.
 * Sem data no rascunho: nada a recusar.
 */
export function rascunhoComDataRuim(
  draft: { date?: unknown },
  diasFechados: readonly number[],
): boolean {
  // Ausente = sem data (nada a recusar). Qualquer outro valor, inclusive 0,
  // false, objeto ou array, precisa ser uma data real.
  if (draft.date === null || draft.date === undefined) return false;
  const data = dataDoRascunho(draft.date);
  return data === null || diasFechados.includes(data.getDay());
}
