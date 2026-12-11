import type { DadosDigitados } from "./BookingWizardSteps";
import type { BookingDraft } from "./types";

/**
 * O rascunho depois do conflito: sem o horário perdido (o dia fica) e, com
 * "sem preferência", sem o profissional que o horário tinha fixado, para
 * recarregar a página não prender a escolha num profissional só.
 */
export function rascunhoAposHorarioOcupado(
  rascunho: BookingDraft,
  semPreferencia: boolean,
): BookingDraft {
  return {
    ...rascunho,
    time: null,
    ...(semPreferencia
      ? { professionalId: null, professionalName: "Sem preferência", semPreferencia: true }
      : {}),
  };
}

/**
 * F16: o que a rota do agendamento faz quando a etapa de dados avisa que o
 * horário foi ocupado, e quando o contexto do agendamento muda. Funções puras
 * sobre as ações da rota, para o comportamento ter teste próprio (a rota é
 * grande demais para montar no DOM).
 */
export type AcoesDoHorarioOcupado = {
  guardarDados: (dados: DadosDigitados) => void;
  devolverHold: (holdId: string) => void;
  limparHold: () => void;
  limparProfissional: () => void;
  limparHorario: () => void;
  /** Grava `rascunhoAposHorarioOcupado` no rascunho guardado, se houver. */
  ajustarRascunho: (opcoes: { semPreferencia: boolean }) => void;
  ligarAviso: () => void;
  irParaEtapaDoHorario: () => void;
};

export function voltarPorHorarioOcupado(
  dados: DadosDigitados,
  estado: { holdId: string | null; semPreferencia: boolean },
  acoes: AcoesDoHorarioOcupado,
) {
  // o que a pessoa digitou volta preenchido (só na memória da página)
  acoes.guardarDados(dados);
  // hold do horário perdido não fica preso nem contando tempo de outro horário
  if (estado.holdId) acoes.devolverHold(estado.holdId);
  acoes.limparHold();
  acoes.limparHorario();
  // "sem preferência": o horário tinha fixado um profissional; a volta mostra
  // de novo os horários de todos
  if (estado.semPreferencia) acoes.limparProfissional();
  acoes.ajustarRascunho({ semPreferencia: estado.semPreferencia });
  acoes.ligarAviso();
  acoes.irParaEtapaDoHorario();
}

export type AcoesDoContexto = {
  apagarDados: () => void;
  desligarAviso: () => void;
  esquecerSemPreferencia: () => void;
};

/**
 * Trocou o serviço ou o profissional: é outro agendamento. Os dados guardados
 * no conflito valem só para escolher outro horário do MESMO agendamento; aqui
 * somem (num aparelho compartilhado, não podem preencher o agendamento seguinte).
 */
export function recomecarContexto(acoes: AcoesDoContexto) {
  acoes.apagarDados();
  acoes.desligarAviso();
  acoes.esquecerSemPreferencia();
}
