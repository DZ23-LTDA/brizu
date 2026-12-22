import {
  horarioDoDiaValido,
  MENSAGEM_DURACAO_ZERO,
  minutosDoHorario,
} from "@/lib/agenda/expediente/horario-valido";

/**
 * O horário de funcionamento da semana como as telas de Funcionamento e de Configurações o editam (F20): sete
 * dias, cada um com Aberto/Fechado, abertura, fechamento e (só no Funcionamento) o intervalo. Aqui ficam a leitura
 * das linhas de `business_hours`, a conta de quais dias mudaram e o corpo do `salvar_expediente_cas` (que grava
 * tudo numa transação, comparando com o que a tela leu), todos pela regra única de horario-valido.ts.
 */

/** segunda a domingo, como a dona lê a semana; weekday do banco: 0 = domingo */
export const DIAS_DA_SEMANA: ReadonlyArray<{ weekday: number; nome: string }> = [
  { weekday: 1, nome: "Segunda" },
  { weekday: 2, nome: "Terça" },
  { weekday: 3, nome: "Quarta" },
  { weekday: 4, nome: "Quinta" },
  { weekday: 5, nome: "Sexta" },
  { weekday: 6, nome: "Sábado" },
  { weekday: 0, nome: "Domingo" },
];

export const ABERTURA_PADRAO = "09:00";
export const FECHAMENTO_PADRAO = "18:00";

export type DiaEditavel = {
  weekday: number;
  /** o dia tem linha no banco? (sem linha, o salvar INSERE) */
  existe: boolean;
  closed: boolean;
  /** "HH:MM" ou "" */
  open: string;
  close: string;
  breakStart: string;
  breakEnd: string;
};

type LinhaDoBanco = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  break_start?: string | null;
  break_end?: string | null;
  closed: boolean | null;
};

/** "09:00:00" (formato do Postgres) vira "09:00"; vazio fica vazio */
export function hhmm(v: unknown): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? "").trim());
  return m ? `${m[1]!.padStart(2, "0")}:${m[2]}` : "";
}

/** os sete dias, na ordem de segunda a domingo; o dia sem linha aparece Fechado e sem horas */
export function semanaDasLinhas(linhas: readonly LinhaDoBanco[]): DiaEditavel[] {
  return DIAS_DA_SEMANA.map(({ weekday }) => {
    const l = linhas.find((x) => x.weekday === weekday);
    if (!l) {
      return {
        weekday,
        existe: false,
        closed: true,
        open: "",
        close: "",
        breakStart: "",
        breakEnd: "",
      };
    }
    return {
      weekday,
      existe: true,
      closed: l.closed === true,
      open: hhmm(l.opens_at),
      close: hhmm(l.closes_at),
      breakStart: hhmm(l.break_start),
      breakEnd: hhmm(l.break_end),
    };
  });
}

/** reabrir um dia sem horário guardado começa num padrão editável; fechar não inventa horário */
export function alternarDia(d: DiaEditavel, aberto: boolean): DiaEditavel {
  return aberto
    ? {
        ...d,
        closed: false,
        open: d.open || ABERTURA_PADRAO,
        close: d.close || FECHAMENTO_PADRAO,
      }
    : { ...d, closed: true };
}

/** o que impede este dia de ser salvo, em português; null se está certo */
export function erroDoDia(d: DiaEditavel): string | null {
  if (d.closed) return null;
  if (minutosDoHorario(d.open) === null || minutosDoHorario(d.close) === null) {
    return "Informe a abertura e o fechamento.";
  }
  if (!horarioDoDiaValido({ closed: false, opens_at: d.open, closes_at: d.close })) {
    return `Horário inválido: corrija. ${MENSAGEM_DURACAO_ZERO}`;
  }
  const temInicio = d.breakStart !== "";
  const temFim = d.breakEnd !== "";
  if (temInicio !== temFim) return "O intervalo precisa de início e fim, ou nenhum dos dois.";
  if (temInicio && d.breakStart === d.breakEnd)
    return "O início e o fim do intervalo não podem ser iguais.";
  if (
    temInicio &&
    (minutosDoHorario(d.breakStart) === null || minutosDoHorario(d.breakEnd) === null)
  ) {
    return "Informe o intervalo no formato de hora.";
  }
  return null;
}

export function diaMudou(atual: DiaEditavel, lido: DiaEditavel, comIntervalo: boolean): boolean {
  if (atual.closed !== lido.closed || atual.open !== lido.open || atual.close !== lido.close)
    return true;
  return comIntervalo && (atual.breakStart !== lido.breakStart || atual.breakEnd !== lido.breakEnd);
}

/** só os dias que mudaram em relação ao que a tela leu */
export function diasAlterados(
  atuais: readonly DiaEditavel[],
  lidos: readonly DiaEditavel[],
  comIntervalo: boolean,
): DiaEditavel[] {
  return atuais.filter((d) => {
    const lido = lidos.find((l) => l.weekday === d.weekday);
    return !lido || diaMudou(d, lido, comIntervalo);
  });
}

/**
 * O corpo do salvar_expediente_cas: cada dia alterado leva o "antes" (o que a tela leu; null se o dia não tinha
 * linha), e o banco só muda o dia que ainda está assim. O intervalo só vai quando a tela o edita.
 */
export function corpoDoSalvar(
  alterados: readonly DiaEditavel[],
  lidos: readonly DiaEditavel[],
  comIntervalo: boolean,
) {
  return alterados.map((d) => {
    const lido = lidos.find((l) => l.weekday === d.weekday);
    return {
      weekday: d.weekday,
      opens_at: d.open,
      closes_at: d.close,
      closed: d.closed,
      ...(comIntervalo ? { break_start: d.breakStart, break_end: d.breakEnd } : {}),
      // o intervalo entra no "antes" quando a tela o edita: o banco confere os dois, e outra tela que mudou só o
      // intervalo não tem a mudança apagada sem aviso
      antes: lido?.existe
        ? {
            open: lido.open,
            close: lido.close,
            closed: lido.closed,
            ...(comIntervalo ? { break_start: lido.breakStart, break_end: lido.breakEnd } : {}),
          }
        : null,
    };
  });
}

/** os nomes dos dias, para a mensagem de conflito (BH409 devolve os weekdays) */
export function nomesDosDias(weekdays: readonly number[]): string {
  return weekdays
    .map((wd) => DIAS_DA_SEMANA.find((d) => d.weekday === wd)?.nome ?? String(wd))
    .join(", ");
}
