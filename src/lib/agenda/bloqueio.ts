/**
 * Bloqueio de agenda (férias, atestado, folga): as contas e regras que a tela e
 * o servidor usam. Um bloqueio é UMA linha de `barber_schedule_blocks`, de
 * qualquer duração: a disponibilidade, o link público e as reservas leem por
 * sobreposição, então férias de 15 dias cabem num lançamento só. O que repete
 * toda semana é uma linha de `brizu_bloqueios_semanais`, e o banco cria uma
 * linha por data (`serie_id`), 12 meses à frente.
 */
import {
  dataValida,
  diaDaSemana,
  diaNaLoja,
  hojeNaLoja,
  horarioNaLoja,
  instanteNaLoja,
  somarDias,
} from "@/lib/shop-clock";

export const MOTIVOS_DE_BLOQUEIO = ["ferias", "atestado", "folga", "pausa", "outro"] as const;
export type MotivoDeBloqueio = (typeof MOTIVOS_DE_BLOQUEIO)[number];

export const ROTULO_DO_MOTIVO: Record<MotivoDeBloqueio, string> = {
  ferias: "Férias",
  atestado: "Atestado",
  folga: "Folga",
  pausa: "Pausa",
  outro: "Outro",
};

export const rotuloDosMarcados = (n: number) =>
  n === 1 ? "1 atendimento neste horário" : `${n} atendimentos neste horário`;

export const LIMITE_DO_TITULO = 100;
export const LIMITE_DO_DETALHE = 500;
/** 366 dias de calendário (a mudança de horário pode somar uma hora) */
const DURACAO_MAXIMA_MS = 366 * 86_400_000 + 3_600_000;

export const ERRO_DATA_FINAL = "A data final precisa ser igual ou depois da inicial.";
export const ERRO_HORA_FINAL = "A hora final precisa ser depois da inicial.";
export const ERRO_DURACAO = "O bloqueio pode ter no máximo 1 ano.";
export const ERRO_DATA = "Escolha a data.";
export const ERRO_HORA = "Escolha a hora de início e a de fim.";
export const ERRO_PASSADO = "Esse período já passou.";
export const ERRO_MOTIVO = "Escreva o motivo.";
export const ERRO_TEXTO_RESERVADO =
  "O detalhe não pode começar com “gcal:”, “feriado:” nem “dia_fechado:”.";
export const ERRO_SEM_DATA_NO_PERIODO = "Nenhuma data futura cai nesse período.";
export const ERRO_COMECO_LONGE = "A repetição precisa começar em até 1 ano.";

/**
 * `reason` também guarda a origem dos bloqueios do sistema ("gcal:<evento>",
 * "feriado_nacional:<dia>"…). Texto digitado com esse começo seria apagado pela
 * sincronização do Google ou travaria ela. O banco confere a mesma regra
 * (private.brizu_bloqueio_pela_api).
 */
export function textoReservado(texto: string): boolean {
  return /^\s*(gcal|feriado\w*|dia_fechado)\s*:/i.test(texto);
}

/** Veio da agenda do Google: some de lá, não daqui (o banco recusa a remoção). */
export function veioDoGoogle(motivo: string | null): boolean {
  return motivo !== null && /^\s*gcal\s*:/i.test(motivo);
}

export type FormularioDoBloqueio = {
  motivo: MotivoDeBloqueio;
  /** só em "outro": o que aparece na agenda */
  qual: string;
  detalhe: string;
  /** "" = todos os profissionais */
  profissionalId: string;
  quando: "um_dia" | "varios_dias" | "toda_semana";
  /** só em "toda_semana": 0 = domingo */
  diaDaSemana: number;
  /** só em "toda_semana": sem data para acabar */
  semFim: boolean;
  de: string;
  ate: string;
  diaInteiro: boolean;
  inicio: string;
  fim: string;
};

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

type Periodo = { ok: true; startsAt: string; endsAt: string } | { ok: false; erro: string };

/** Do formulário para os instantes no relógio da loja (`fuso`); dia inteiro vai até a meia-noite seguinte. */
export function periodoDoBloqueio(
  form: FormularioDoBloqueio,
  fuso: string,
  agora: Date = new Date(),
): Periodo {
  const recusa = (erro: string): Periodo => ({ ok: false, erro });
  const varios = form.quando === "varios_dias";
  if (!dataValida(form.de) || (varios && !dataValida(form.ate))) return recusa(ERRO_DATA);
  let inicio: Date;
  let fim: Date;
  if (varios || form.diaInteiro) {
    const ultimo = varios ? form.ate : form.de;
    if (ultimo < form.de) return recusa(ERRO_DATA_FINAL);
    inicio = instanteNaLoja(form.de, "00:00", fuso);
    fim = instanteNaLoja(somarDias(ultimo, 1), "00:00", fuso);
  } else {
    if (!HORA.test(form.inicio) || !HORA.test(form.fim)) return recusa(ERRO_HORA);
    if (form.fim <= form.inicio) return recusa(ERRO_HORA_FINAL);
    inicio = instanteNaLoja(form.de, form.inicio, fuso);
    fim = instanteNaLoja(form.de, form.fim, fuso);
  }
  if (duracaoLonga(inicio, fim)) return recusa(ERRO_DURACAO);
  if (fim <= agora) return recusa(ERRO_PASSADO);
  return { ok: true, startsAt: inicio.toISOString(), endsAt: fim.toISOString() };
}

/**
 * De agora até a meia-noite do relógio da loja. O começo desce para o quarto de hora: dois toques seguidos
 * pedem o MESMO período, e o banco responde que ele já existe em vez de gravar dois.
 */
export function restoDeHoje(
  fuso: string,
  agora: Date = new Date(),
): { startsAt: string; endsAt: string } {
  const quarto = 15 * 60_000;
  return {
    startsAt: new Date(Math.floor(agora.getTime() / quarto) * quarto).toISOString(),
    endsAt: instanteNaLoja(somarDias(hojeNaLoja(agora, fuso), 1), "00:00", fuso).toISOString(),
  };
}

/** O bloqueio que repete toda semana, como o banco recebe (dia e hora no relógio da loja). */
export type Repeticao = {
  diaDaSemana: number;
  valeDe: string;
  valeAte?: string;
  inicio?: string;
  fim?: string;
};

export function repeticaoDoBloqueio(
  form: FormularioDoBloqueio,
  fuso: string,
  agora: Date = new Date(),
): { ok: true; repeticao: Repeticao } | { ok: false; erro: string } {
  const recusa = (erro: string) => ({ ok: false as const, erro });
  if (!dataValida(form.de) || (!form.semFim && !dataValida(form.ate))) return recusa(ERRO_DATA);
  const hoje = hojeNaLoja(agora, fuso);
  if (form.de < hoje) return recusa(ERRO_PASSADO);
  const primeira = somarDias(form.de, (form.diaDaSemana - diaDaSemana(form.de) + 7) % 7);
  if (!form.semFim) {
    if (form.ate < form.de) return recusa(ERRO_DATA_FINAL);
    if (primeira > form.ate) return recusa(ERRO_SEM_DATA_NO_PERIODO);
  }
  // o banco cria as datas até 12 meses à frente: começar depois não fecharia nada
  if (primeira > somarDias(hoje, 365)) return recusa(ERRO_COMECO_LONGE);
  const repeticao: Repeticao = { diaDaSemana: form.diaDaSemana, valeDe: form.de };
  if (!form.semFim) repeticao.valeAte = form.ate;
  if (!form.diaInteiro) {
    if (!HORA.test(form.inicio) || !HORA.test(form.fim)) return recusa(ERRO_HORA);
    if (form.fim <= form.inicio) return recusa(ERRO_HORA_FINAL);
    repeticao.inicio = form.inicio;
    repeticao.fim = form.fim;
  }
  return { ok: true, repeticao };
}

const TODO_DIA = [
  "Todo domingo",
  "Toda segunda-feira",
  "Toda terça-feira",
  "Toda quarta-feira",
  "Toda quinta-feira",
  "Toda sexta-feira",
  "Todo sábado",
];

/** "Toda segunda-feira, dia inteiro, sem data para acabar", "Todo sábado, 12:00 às 13:00, até 30/06/2027". */
export function rotuloDaRepeticao(serie: {
  dia_da_semana: number;
  inicio: string | null;
  fim: string | null;
  vale_ate: string | null;
}): string {
  const horas =
    serie.inicio && serie.fim
      ? `${serie.inicio.slice(0, 5)} às ${serie.fim.slice(0, 5)}`
      : "dia inteiro";
  const fim = serie.vale_ate ? `até ${dataBR(serie.vale_ate)}` : "sem data para acabar";
  return `${TODO_DIA[serie.dia_da_semana] ?? "Toda semana"}, ${horas}, ${fim}`;
}

/** Junta as ocorrências da mesma repetição: a lista mostra uma linha por repetição. */
export function separarRepeticoes<T extends { serie_id: string | null }>(
  bloqueios: T[],
): { avulsos: T[]; repeticoes: T[][] } {
  const avulsos: T[] = [];
  const porSerie = new Map<string, T[]>();
  for (const b of bloqueios) {
    if (!b.serie_id) {
      avulsos.push(b);
      continue;
    }
    const datas = porSerie.get(b.serie_id);
    if (datas) datas.push(b);
    else porSerie.set(b.serie_id, [b]);
  }
  return { avulsos, repeticoes: [...porSerie.values()] };
}

/**
 * Os atendimentos que ficaram embaixo e a pessoa não viu na prévia: a reserva entrou enquanto ela decidia.
 * As listas vêm cortadas nas primeiras; o total conta também a que ficou de fora delas.
 */
export function marcadosNovos<T extends { id: string }>(
  vistos: { total: number; atendimentos: T[] } | null,
  agora: { total: number; atendimentos: T[] },
): { total: number; atendimentos: T[] } {
  const ids = new Set(vistos?.atendimentos.map((a) => a.id));
  const atendimentos = agora.atendimentos.filter((a) => !ids.has(a.id));
  return {
    total: Math.max(atendimentos.length, agora.total - (vistos?.total ?? 0)),
    atendimentos,
  };
}

/** O bloqueio cobre algum momento deste dia da loja? Férias aparecem em todos os dias, não só no primeiro. */
export function bloqueioNoDia(
  bloqueio: { starts_at: string; ends_at: string },
  dia: string,
  fuso: string,
): boolean {
  return (
    new Date(bloqueio.starts_at) < instanteNaLoja(somarDias(dia, 1), "00:00", fuso) &&
    new Date(bloqueio.ends_at) > instanteNaLoja(dia, "00:00", fuso)
  );
}

export function duracaoLonga(inicio: Date, fim: Date): boolean {
  return fim.getTime() - inicio.getTime() > DURACAO_MAXIMA_MS;
}

/** O texto digitado serve? `null` = serve. */
export function erroDoTexto(motivo: MotivoDeBloqueio, qual: string, detalhe: string) {
  if (motivo === "outro" && !qual.trim()) return ERRO_MOTIVO;
  if (textoReservado(detalhe)) return ERRO_TEXTO_RESERVADO;
  return null;
}

const dataBR = (iso: string) => iso.split("-").reverse().join("/");

/** "05/01/2027 a 19/01/2027, dia inteiro", "05/01/2027, 12:00 às 13:00"… no relógio da loja. */
export function rotuloDoPeriodo(startsAt: string, endsAt: string, fuso: string): string {
  const de = diaNaLoja(startsAt, fuso);
  const horaIni = horarioNaLoja(startsAt, fuso);
  const horaFim = horarioNaLoja(endsAt, fuso);
  const fimDia = diaNaLoja(endsAt, fuso);
  const ateMeiaNoite = horaFim === "00:00";
  const ultimo = ateMeiaNoite ? somarDias(fimDia, -1) : fimDia;
  if (horaIni === "00:00" && ateMeiaNoite) {
    return `${de === ultimo ? dataBR(de) : `${dataBR(de)} a ${dataBR(ultimo)}`}, dia inteiro`;
  }
  if (de === ultimo) return `${dataBR(de)}, ${horaIni} às ${ateMeiaNoite ? "24:00" : horaFim}`;
  return `${dataBR(de)}, ${horaIni}, até ${dataBR(ultimo)}, ${ateMeiaNoite ? "24:00" : horaFim}`;
}

/** "05/01/2027 às 14:30" no relógio da loja. */
export function quandoComeca(startsAt: string, fuso: string): string {
  return `${dataBR(diaNaLoja(startsAt, fuso))} às ${horarioNaLoja(startsAt, fuso)}`;
}

/**
 * O que a grade mostra: ela fica à vista no balcão, e atestado é dado de saúde
 * de quem trabalha na loja. O motivo certo aparece só na lista de bloqueios.
 */
export function tituloNaGrade(titulo: string): string {
  return /atestado/i.test(titulo) ? "Ausente" : titulo;
}
