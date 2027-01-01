import { hojeNoFuso } from "@/lib/comum/datetime";
import { format } from "date-fns";

/**
 * Data salva no rascunho do agendamento ("AAAA-MM-DD") convertida para Date
 * ao meio-dia do navegador (o mesmo critério de `hojeNoFuso` e da lista de dias:
 * o dia de calendário não muda com horário de verão nem com o fuso do
 * navegador), só se existir no calendário. "2026-02-31" não existe (o Date
 * normalizaria para 3 de março): devolve null e o rascunho perde a data.
 */
export function dataDoRascunho(valor: unknown): Date | null {
  // Vem do armazenamento do navegador: pode ser qualquer coisa (versão antiga,
  // edição manual). Só texto entra.
  if (typeof valor !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!m) return null;
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(ano, mes - 1, dia, 12);
  return d.getFullYear() === ano && d.getMonth() === mes - 1 && d.getDate() === dia ? d : null;
}

/**
 * Instante do horário do rascunho, ou null se ausente ou inválido. Só vale um
 * instante COMPLETO (data, hora e fuso explícito: "Z" ou "+00:00"), como o
 * `starts_at` que o servidor devolve. Data sem hora ("2026-12-09") ou hora sem
 * fuso seriam lidas em UTC ou no fuso do navegador e trariam o dia errado.
 */
export function instanteDoRascunho(valor: unknown): Date | null {
  if (typeof valor !== "string") return null;
  // hora 00-23, minuto e segundo 00-59, deslocamento ISO com dois-pontos (ou Z):
  // "24:00" e "+0300" o Date aceitaria rolando o dia ou lendo de outro jeito
  if (
    !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-](0\d|1[0-4]):[0-5]\d)$/.test(
      valor,
    )
  ) {
    return null;
  }
  // 31/02 existe no texto mas não no calendário (o Date rolaria para março);
  // ano fora de 2000 a 2100 não é horário de agendamento
  const [ano, mes, dia] = [
    Number(valor.slice(0, 4)),
    Number(valor.slice(5, 7)),
    Number(valor.slice(8, 10)),
  ];
  if (ano < 2000 || ano > 2100) return null;
  const civil = new Date(Date.UTC(ano, mes - 1, dia));
  if (civil.getUTCMonth() !== mes - 1 || civil.getUTCDate() !== dia) return null;
  // microssegundos do Postgres (.123456): o formato que todo navegador lê tem
  // até 3 casas; o resto não muda o minuto do horário
  const t = new Date(valor.replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(t.getTime()) ? null : t;
}

/**
 * Duração do horário do rascunho em minutos, ou null se ausente ou inválida.
 * Vem do armazenamento do navegador (pode ter sido adulterada): só minutos
 * inteiros de 1 a 1440 (um dia). Fora disso o fim do horário pode nem ser uma
 * data representável e o envio quebraria.
 */
const DURACAO_MAXIMA_DO_RASCUNHO = 24 * 60;
export function duracaoDoRascunho(valor: unknown): number | null {
  return typeof valor === "number" &&
    Number.isInteger(valor) &&
    valor > 0 &&
    valor <= DURACAO_MAXIMA_DO_RASCUNHO
    ? valor
    : null;
}

/**
 * Data EFETIVA do rascunho no fuso da loja (TEC-15). Com horário escolhido, a
 * fonte autoritativa é o INSTANTE: o dia é o do instante no calendário da loja.
 * O campo `date` só vale sem horário. Rascunhos gravados antes da correção do
 * fuso guardavam `date` no calendário do NAVEGADOR (um navegador em UTC às 22:30
 * de São Paulo gravava o dia seguinte); restaurar por ele mostraria um dia
 * diferente do horário. Sem o fuso da loja (ainda carregando), fica o `date`.
 */
export function dataEfetivaDoRascunho(
  draft: { date?: unknown; time?: unknown },
  fusoDaLoja: string | null,
): Date | null {
  const instante = fusoDaLoja ? instanteDoRascunho(draft.time) : null;
  if (fusoDaLoja && instante) return hojeNoFuso(fusoDaLoja, instante);
  return dataDoRascunho(draft.date);
}

/**
 * O rascunho pode voltar direto para a confirmação (etapa 6)? Só com o fuso da
 * loja já conhecido (antes dele o dia do horário não é decidível), um horário
 * válido COM duração válida (a confirmação só se desenha com o horário montado)
 * e um dia em que a loja abre. Regra única dos dois caminhos de login e da
 * restauração.
 */
export function rascunhoProntoParaConfirmar(
  draft: { date?: unknown; time?: unknown; duration?: unknown },
  diasFechados: readonly number[],
  fusoDaLoja: string | null | undefined,
  datasAbertas: readonly string[] = [],
): boolean {
  if (!fusoDaLoja || !instanteDoRascunho(draft.time) || !duracaoDoRascunho(draft.duration)) {
    return false;
  }
  return !rascunhoComDataRuim(draft, diasFechados, fusoDaLoja, datasAbertas);
}

/**
 * A loja não abre nesse dia do calendário? Dia da semana fechado, salvo a data com horário especial
 * (domingo de véspera, plantão). `data` é meia-noite local do aparelho, como a das telas.
 */
export function lojaNaoAbre(
  data: Date,
  diasFechados: readonly number[],
  datasAbertas: readonly string[] = [],
): boolean {
  return diasFechados.includes(data.getDay()) && !datasAbertas.includes(format(data, "yyyy-MM-dd"));
}

/**
 * A data do rascunho não serve? (inexistente no calendário ou dia em que a
 * loja não abre). Regra ÚNICA usada pelo carregamento e pelos dois caminhos de
 * login do agendamento, para nenhum deles promover a etapa final com data ruim.
 * Sem data no rascunho: nada a recusar.
 */
export function rascunhoComDataRuim(
  draft: { date?: unknown; time?: unknown },
  diasFechados: readonly number[],
  fusoDaLoja: string | null,
  datasAbertas: readonly string[] = [],
): boolean {
  // Com o fuso da loja e um horário válido, o dia que vale é o do instante
  // (dataEfetivaDoRascunho), inclusive para conferir se a loja abre nele.
  if (fusoDaLoja && instanteDoRascunho(draft.time)) {
    const data = dataEfetivaDoRascunho(draft, fusoDaLoja);
    return data === null || lojaNaoAbre(data, diasFechados, datasAbertas);
  }
  // Ausente = sem data (nada a recusar). Qualquer outro valor, inclusive 0,
  // false, objeto ou array, precisa ser uma data real.
  if (draft.date === null || draft.date === undefined) return false;
  const data = dataDoRascunho(draft.date);
  return data === null || lojaNaoAbre(data, diasFechados, datasAbertas);
}
