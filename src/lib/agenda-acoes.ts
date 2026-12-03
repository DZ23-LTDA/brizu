/*
 * Respostas e mensagens das funções do banco da Agenda (migração 20261124001940):
 * mover atendimento e agendamento rápido (com e sem pacote). `authenticated` só lê
 * appointments; quem decide é o banco, a tela só explica a resposta.
 */
import { MENSAGEM_LOJA_SOMENTE_LEITURA } from "@/lib/loja-somente-leitura";

export type RespostaMover =
  | {
      ok: true;
      idempotente: boolean;
      starts_at: string;
      ends_at: string;
      professional_id: string;
    }
  | { ok: false; code: string; status?: string };

/** Texto para cada recusa de brizu_mover_atendimento. */
export function mensagemDoMover(code: string): string {
  switch (code) {
    case "HORARIO_OCUPADO":
      return "Horário em conflito com outro agendamento.";
    case "BLOQUEADO":
      return "Esse horário está bloqueado na agenda.";
    case "DATA_INVALIDA":
      return "Não dá para mover um agendamento para um horário que já passou.";
    case "ESTADO_INVALIDO":
      return "Este atendimento já foi encerrado e não pode ser movido.";
    case "PROFISSIONAL_INVALIDO":
      return "Esse profissional não está ativo nesta loja.";
    case "LOJA_SOMENTE_LEITURA":
      return MENSAGEM_LOJA_SOMENTE_LEITURA;
    case "SEM_SESSAO":
      return MENSAGEM_SESSAO_EXPIRADA;
    case "NAO_ENCONTRADO":
      return "Esse agendamento não é mais desta loja ou você não pode movê-lo. A agenda foi atualizada.";
    default:
      return "Não foi possível mover o agendamento.";
  }
}

export const MENSAGEM_SESSAO_EXPIRADA = "Sua sessão expirou. Entre de novo para continuar.";

export type RespostaAgendarComPacote =
  | { ok: true; appointment_id: string; sessions_left: number }
  | { ok: false; code: string };

/**
 * Texto para cada recusa do agendamento rápido: brizu_agendar_com_pacote (com pacote)
 * e book_appointment_admin_authorized (sem pacote, códigos em inglês do banco).
 */
export function mensagemDoAgendarComPacote(code: string): string {
  switch (code) {
    case "slot_taken":
      return "Horário em conflito com outro agendamento.";
    case "blocked":
      return "Esse horário está bloqueado na agenda.";
    case "invalid_time":
    case "invalid_date":
      return "Data ou horário inválidos.";
    case "not_authorized":
    case "NAO_AUTORIZADO":
      return "Você não tem permissão para agendar nesta agenda.";
    case "PACOTE_INVALIDO":
      return "Esse pacote não é deste cliente nesta loja.";
    case "PACOTE_INATIVO":
      return "Esse pacote não está ativo.";
    case "PACOTE_VENCIDO":
      return "Esse pacote está vencido.";
    case "PACOTE_ESGOTADO":
      return "Esse pacote não tem mais sessões.";
    case "PACOTE_NAO_COBRE":
      return "Esse pacote não cobre este serviço.";
    case "DURACAO_INVALIDA":
    case "SERVICO_INVALIDO":
      return "A duração do serviço mudou. Recarregue a agenda e tente de novo.";
    case "PRECO_DIVERGENTE":
      return "O preço do serviço mudou. Recarregue a agenda e tente de novo.";
    case "LOJA_SOMENTE_LEITURA":
      return MENSAGEM_LOJA_SOMENTE_LEITURA;
    case "SEM_SESSAO":
      return MENSAGEM_SESSAO_EXPIRADA;
    default:
      return "Não foi possível criar o agendamento.";
  }
}
