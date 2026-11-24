/**
 * Regras puras dos feriados na agenda (sem rede nem banco; testáveis no cliente e no servidor).
 *
 * Feriado fechado = um bloqueio da LOJA INTEIRA em barber_schedule_blocks
 * (professional_id nulo) cobrindo o dia local da loja. Esse bloqueio já é
 * respeitado pelo motor de disponibilidade (availability.server.ts) e pelas
 * funções SQL de reserva (hold_slot, check_slot_conflict, ...). O campo reason
 * guarda a marca "feriado_nacional:AAAA-MM-DD" para achar/desfazer o bloqueio.
 */

export const MARCA_FERIADO = "feriado_nacional:";

export function marcaFeriado(data: string): string {
  return `${MARCA_FERIADO}${data}`;
}

export function dataDaMarca(reason: string | null | undefined): string | null {
  if (!reason || !reason.startsWith(MARCA_FERIADO)) return null;
  const data = reason.slice(MARCA_FERIADO.length);
  return /^\d{4}-\d{2}-\d{2}$/.test(data) ? data : null;
}

/** Data de hoje (AAAA-MM-DD) no fuso da loja. */
export function hojeNoFuso(timeZone: string, agora: Date = new Date()): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(agora);
  const v = (t: string) => partes.find((p) => p.type === t)?.value ?? "";
  return `${v("year")}-${v("month")}-${v("day")}`;
}

export type FeriadoDaLoja = {
  data: string;
  nome: string;
  /** Dia já passou no fuso da loja (não dá mais para mudar). */
  passado: boolean;
  /** Dá para fechar/reabrir: futuro e confirmado também pelo banco. */
  podeFechar: boolean;
  /** A loja fecha neste feriado (há bloqueio do dia inteiro). */
  fechado: boolean;
  /** Agendamentos ativos já marcados neste dia (o fechamento não os cancela). */
  agendamentos: number;
};

export type RespostaFeriados = {
  ano: number;
  /** Anos que dá para escolher (atual e próximo, no fuso da loja). */
  anos: number[];
  /** false = BrasilAPI fora do ar e sem cache; a tela avisa e não oferece ações. */
  disponivel: boolean;
  feriados: FeriadoDaLoja[];
};

const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "sex, 25 de dez" — a partir da data civil, sem depender de fuso. */
export function rotuloData(data: string): string {
  const [a, m, d] = data.split("-").map(Number);
  const dia = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  return `${DIAS[dia]}, ${d} de ${MESES[m - 1]}`;
}
