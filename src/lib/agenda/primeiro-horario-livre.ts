/**
 * O primeiro horário livre do expediente para abrir o "Novo agendamento" (PH-15): começa na ABERTURA exata (não na
 * hora cheia de baixo: abertura 08:30 não vira 08:00), anda de quinze em quinze minutos, pula o intervalo e os
 * atendimentos do profissional, e não passa do fechamento. Devolve minutos desde a meia-noite, ou `null` se o
 * expediente não tem mais horário. Só a PRIMEIRA sugestão: quem decide se pode é o banco, e a pessoa pode mudar.
 */
export type OcupacaoEmMinutos = { inicioMin: number; fimMin: number };

const PASSO_MIN = 15;

/** "08:30" ou "08:30:00" -> minutos desde a meia-noite; `24:00` e "00:00" de fechamento valem o fim do dia. */
export function minutosDoHorario(
  hhmm: string | null | undefined,
  ehFechamento = false,
): number | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(":").map(Number);
  if (!Number.isFinite(h)) return null;
  const total = h * 60 + (Number.isFinite(m) ? m : 0);
  return ehFechamento && total === 0 ? 24 * 60 : total;
}

export function primeiroHorarioLivre(entrada: {
  abre: string | null | undefined;
  fecha: string | null | undefined;
  intervalo?: { inicio: string; fim: string } | null;
  ocupados: OcupacaoEmMinutos[];
  /** nada antes disso (hoje: o próximo quarto de hora); 0 para outro dia */
  aPartirDeMin?: number;
}): number | null {
  const abre = minutosDoHorario(entrada.abre);
  let fecha = minutosDoHorario(entrada.fecha, true);
  if (abre === null || fecha === null) return null;
  // expediente que passa da meia-noite (18:00 às 02:00, F20): a sugestão de HOJE vai até 24:00; a madrugada é do
  // dia seguinte da grade
  if (fecha < abre) fecha = 24 * 60;
  // abertura igual ao fechamento (inválido) não tem horário a sugerir
  if (fecha === abre) return null;
  const pausaIni = minutosDoHorario(entrada.intervalo?.inicio);
  const pausaFim = minutosDoHorario(entrada.intervalo?.fim);
  const pausa = pausaIni !== null && pausaFim !== null && pausaFim > pausaIni;
  const piso = Math.max(abre, entrada.aPartirDeMin ?? 0);
  // o primeiro passo da grade (a abertura e de quinze em quinze) que não é antes do piso
  const primeiro = abre + Math.ceil((piso - abre) / PASSO_MIN) * PASSO_MIN;
  for (let t = primeiro; t < fecha; t += PASSO_MIN) {
    if (pausa && t >= pausaIni! && t < pausaFim!) continue;
    if (entrada.ocupados.some((o) => t >= o.inicioMin && t < o.fimMin)) continue;
    return t;
  }
  return null;
}
