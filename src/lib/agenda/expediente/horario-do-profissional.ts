import type { FicamDeFora } from "@/lib/agenda/expediente/dia-especial";
import {
  DIAS_DA_SEMANA,
  erroDoDia,
  type DiaEditavel,
} from "@/lib/agenda/expediente/expediente-da-semana";
import { MENSAGEM_DURACAO_ZERO, situacaoDoDia } from "@/lib/agenda/expediente/horario-valido";

/**
 * O horário próprio de cada profissional, do lado da tela: o que as funções de 20261124003700 e 003704 devolvem e
 * recebem. Sem horário próprio a pessoa segue o do estabelecimento; com ele, vale o que cabe nos dois.
 */

type DiaGravado = {
  weekday: number;
  trabalha: boolean;
  inicio: string | null;
  fim: string | null;
  pausa_inicio: string | null;
  pausa_fim: string | null;
};

/** Linha de `brizu_horarios_dos_profissionais`. */
export type HorarioDeQuemAtende = {
  professional_id: string;
  nome: string;
  ativo: boolean;
  /** é quem está lendo */
  eu: boolean;
  proprio: boolean;
  versao: number;
  dias?: DiaGravado[];
};

type CodigoDaRecusa = "SEM_PERMISSAO" | "SOMENTE_LEITURA" | "HORARIO" | "MUDOU";

/** Resposta de `brizu_salvar_horario_do_profissional`. */
export type RespostaDoHorario =
  | { ok: true; versao: number }
  | { ok: false; code: CodigoDaRecusa }
  | { ok: false; code: "FIM_ANTES_DO_INICIO" | "INTERVALO_FORA"; weekday: number }
  | FicamDeFora;

const FIM_ANTES_DO_INICIO =
  "O fim vem antes do início, e o estabelecimento não passa da meia-noite neste dia.";
const INTERVALO_FORA = "O intervalo precisa ficar dentro do horário da pessoa.";

const MENSAGEM: Record<CodigoDaRecusa, string> = {
  SEM_PERMISSAO: "Só a gestão muda o horário da equipe.",
  SOMENTE_LEITURA: "A conta está em modo de leitura: nada foi alterado.",
  HORARIO: "Confira os horários: início, fim e, se houver intervalo, o começo e o fim dele.",
  MUDOU: "Este horário mudou em outra tela. Veja o atual e refaça a mudança.",
};

export function mensagemDaRecusa(
  r: Exclude<RespostaDoHorario, { ok: true } | FicamDeFora>,
): string {
  if (!("weekday" in r)) return MENSAGEM[r.code];
  const dia = DIAS_DA_SEMANA.find((d) => d.weekday === r.weekday)?.nome ?? "Dia";
  return `${dia}: ${r.code === "INTERVALO_FORA" ? INTERVALO_FORA : FIM_ANTES_DO_INICIO}`;
}

/** os sete dias gravados, no formato que a lista da semana edita */
export function semanaDoProfissional(dias: readonly DiaGravado[]): DiaEditavel[] {
  return DIAS_DA_SEMANA.map(({ weekday }) => {
    const d = dias.find((x) => x.weekday === weekday);
    return {
      weekday,
      existe: !!d,
      closed: !d?.trabalha,
      open: d?.inicio ?? "",
      close: d?.fim ?? "",
      breakStart: d?.pausa_inicio ?? "",
      breakEnd: d?.pausa_fim ?? "",
    };
  });
}

/** o corpo do salvar: sempre os sete dias; a folga vai sem horas */
export function corpoDoHorario(dias: readonly DiaEditavel[]) {
  return dias.map((d) =>
    d.closed
      ? { weekday: d.weekday, trabalha: false }
      : {
          weekday: d.weekday,
          trabalha: true,
          inicio: d.open,
          fim: d.close,
          ...(d.breakStart ? { pausa_inicio: d.breakStart, pausa_fim: d.breakEnd } : {}),
        },
  );
}

const comoHorario = (d: DiaEditavel) => ({
  closed: d.closed,
  opens_at: d.open,
  closes_at: d.close,
});

/** início e fim em minutos; o fim passa de 1440 quando vira o dia. null: fechado ou inválido */
function faixa(d: DiaEditavel | undefined): { inicio: number; fim: number } | null {
  const dia = situacaoDoDia(d && comoHorario(d));
  if (dia.tipo === "mesmo_dia") return { inicio: dia.abreMin, fim: dia.fechaMin };
  if (dia.tipo === "vira_o_dia") return { inicio: dia.abreMin, fim: dia.fechaMin + 1440 };
  return null;
}

const minutos = (hora: string) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3));

/** o que impede o dia de ser salvo; a mesma recusa do banco (private.brizu_recusa_do_turno) */
export function erroDoTurno(d: DiaEditavel, loja: DiaEditavel | undefined): string | null {
  if (d.closed) return null;
  const deSempre = erroDoDia(d);
  if (deSempre)
    return deSempre
      .replace("Informe a abertura e o fechamento.", "Informe o início e o fim.")
      .replace(
        MENSAGEM_DURACAO_ZERO,
        "O início e o fim não podem ser o mesmo horário. Para terminar à meia-noite use 00:00.",
      );
  const turno = faixa(d)!;
  const daLoja = faixa(loja);
  if (turno.fim > 1440 && !(daLoja && daLoja.fim >= 1440)) return FIM_ANTES_DO_INICIO;
  if (d.breakStart) {
    const desdeOInicio = (hora: string) => (minutos(hora) - turno.inicio + 1440) % 1440;
    const pausa = desdeOInicio(d.breakStart);
    const volta = desdeOInicio(d.breakEnd);
    if (!(pausa > 0 && pausa < volta && volta < turno.fim - turno.inicio)) return INTERVALO_FORA;
  }
  return null;
}

/** o horário passa do funcionamento? É aceito, mas só vale o que cabe nos dois */
export function avisoDoTurno(d: DiaEditavel, loja: DiaEditavel | undefined): string | null {
  const turno = faixa(d);
  if (!turno) return null;
  const daLoja = faixa(loja);
  if (!daLoja) return "O estabelecimento não abre neste dia: só vale em data com horário especial.";
  if (turno.inicio >= daLoja.inicio && turno.fim <= daLoja.fim) return null;
  return `O estabelecimento abre das ${loja!.open} às ${loja!.close}: fora disso o cliente não reserva.`;
}

/** "13:00 às 19:00, intervalo das 15:00 às 15:30", para quem só lê */
export function horasDoDia(d: DiaEditavel, fechado: string): string {
  if (d.closed || !d.open || !d.close) return fechado;
  const intervalo = d.breakStart ? `, intervalo das ${d.breakStart} às ${d.breakEnd}` : "";
  return `${d.open} às ${d.close}${intervalo}`;
}
