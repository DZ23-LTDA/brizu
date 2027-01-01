/**
 * Horário especial de uma data, do lado da tela: o que as RPCs de 20261124003701 devolvem e o que a
 * equipe lê em cada caso.
 */

/** Linha de `brizu_dias_especiais`. Data removida volta só com a versão (`abre` nulo). */
export type DiaEspecialDaEquipe = {
  dia: string;
  versao: number;
  abre: string | null;
  fecha: string | null;
  pausa_inicio: string | null;
  pausa_fim: string | null;
  motivo: string | null;
  /** nome do feriado ou dia fechado com que a data fica se este horário for removido; nulo: segue a semana */
  fica_fechado: string | null;
};

type CodigoSemLista =
  | "SEM_PERMISSAO"
  | "SOMENTE_LEITURA"
  | "DIA_PASSADO"
  | "HORARIO"
  | "PAUSA_TODA"
  | "MUDOU"
  | "DIA_FECHADO";

/** Nada foi gravado: a mudança deixa estes atendimentos fora do horário, e a gestão confirma com a `conferencia`. */
export type FicamDeFora = {
  ok: false;
  code: "FICAM_DE_FORA";
  conferencia: string;
  total: number;
  atendimentos: Array<{
    id: string;
    starts_at: string;
    cliente: string | null;
    servico: string | null;
    profissional: string | null;
  }>;
};

/** Resposta de `brizu_salvar_dia_especial`. */
export type RespostaDoDiaEspecial =
  | { ok: true; versao: number }
  | { ok: false; code: CodigoSemLista }
  | FicamDeFora;

export const MENSAGEM_DO_DIA_ESPECIAL: Record<CodigoSemLista, string> = {
  SEM_PERMISSAO: "Só a gestão muda o horário de uma data.",
  SOMENTE_LEITURA: "A conta está em modo de leitura: nada foi alterado.",
  DIA_PASSADO: "Essa data já passou.",
  HORARIO:
    "Confira os horários: abertura, fechamento e, se houver intervalo, o início e o fim dele.",
  PAUSA_TODA: "O intervalo ocupa o horário inteiro: não sobraria nenhuma hora para reservar.",
  MUDOU: "Este horário mudou em outra tela. Veja o atual e refaça a mudança.",
  DIA_FECHADO: "Este dia está marcado como fechado. Reabrir já com este horário?",
};

/** "Ao remover, sexta-feira, 25/12/2026 fica fechado (Natal)." */
export function avisoDeQueFicaFechado(dia: string, titulo: string): string {
  const nome = titulo.replace(/^(Feriado|Fechado): /, "");
  return `Ao remover, ${dataPorExtenso(dia)} fica fechado (${nome}).`;
}

export function avisoDeQuemFicaDeFora(total: number): string {
  return total === 1
    ? "1 atendimento fica fora do novo horário. Nenhum será cancelado."
    : `${total} atendimentos ficam fora do novo horário. Nenhum será cancelado.`;
}

/** "quinta-feira, 24/12/2026"; a data é do calendário do estabelecimento, sem fuso. */
export function dataPorExtenso(dia: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dia}T12:00:00Z`));
}
