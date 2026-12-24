/**
 * Bloqueio de agenda (férias, atestado, folga): as contas e regras que a tela e
 * o servidor usam. Um bloqueio é UMA linha de `barber_schedule_blocks`, de
 * qualquer duração: a disponibilidade, o link público e as reservas leem por
 * sobreposição, então férias de 15 dias cabem num lançamento só.
 */
import {
  FUSO_PLATAFORMA,
  dataValida,
  diaNaLoja,
  horarioNaLoja,
  instanteNaLoja,
  somarDias,
} from "@/lib/shop-clock";

export const MOTIVOS_DE_BLOQUEIO = ["ferias", "atestado", "folga", "outro"] as const;
export type MotivoDeBloqueio = (typeof MOTIVOS_DE_BLOQUEIO)[number];

export const ROTULO_DO_MOTIVO: Record<MotivoDeBloqueio, string> = {
  ferias: "Férias",
  atestado: "Atestado",
  folga: "Folga",
  outro: "Outro",
};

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
export const ERRO_TEXTO_RESERVADO = "O detalhe não pode começar com “gcal:” nem “feriado:”.";

/**
 * `reason` também guarda a origem dos bloqueios do sistema ("gcal:<evento>",
 * "feriado_nacional:<dia>"…). Texto digitado com esse começo seria apagado pela
 * sincronização do Google ou travaria ela.
 */
export function textoReservado(texto: string): boolean {
  return /^\s*(gcal|feriado\w*)\s*:/i.test(texto);
}

export type FormularioDoBloqueio = {
  motivo: MotivoDeBloqueio;
  /** só em "outro": o que aparece na agenda */
  qual: string;
  detalhe: string;
  /** "" = toda a loja */
  profissionalId: string;
  quando: "um_dia" | "varios_dias";
  de: string;
  ate: string;
  diaInteiro: boolean;
  inicio: string;
  fim: string;
};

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
    const hora = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!hora.test(form.inicio) || !hora.test(form.fim)) return recusa(ERRO_HORA);
    if (form.fim <= form.inicio) return recusa(ERRO_HORA_FINAL);
    inicio = instanteNaLoja(form.de, form.inicio, fuso);
    fim = instanteNaLoja(form.de, form.fim, fuso);
  }
  if (duracaoLonga(inicio, fim)) return recusa(ERRO_DURACAO);
  if (fim <= agora) return recusa(ERRO_PASSADO);
  return { ok: true, startsAt: inicio.toISOString(), endsAt: fim.toISOString() };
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
export function rotuloDoPeriodo(
  startsAt: string,
  endsAt: string,
  fuso: string = FUSO_PLATAFORMA,
): string {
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
