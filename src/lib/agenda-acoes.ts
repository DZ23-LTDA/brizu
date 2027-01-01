/*
 * Respostas e mensagens das funções do banco da Agenda (migrações 20261124001940 e
 * 20261124001950): mover atendimento, agendamento rápido (com e sem pacote) e desfazer
 * chegada. `authenticated` só lê
 * appointments; quem decide é o banco, a tela só explica a resposta.
 */
import { avisoDoIntervaloParaEquipe } from "@/lib/agenda/intervalo-entre-sessoes";
import type { TrocaDeValor } from "@/lib/agenda/troca-de-valor";
import { MENSAGEM_LOJA_SOMENTE_LEITURA } from "@/lib/loja/loja-somente-leitura";
import { horarioNaLoja } from "@/lib/shop-clock";

export type RespostaMover =
  | {
      ok: true;
      idempotente: boolean;
      starts_at: string;
      ends_at: string;
      professional_id: string;
    }
  /**
   * `ate`: até quando vale a reserva de pagamento (HORARIO_RESERVADO_PAGAMENTO). `minutos`: a duração com o novo
   * profissional, quando ela muda e o horário não coube. `troca`: o que perguntar à equipe (VALOR_DIFERENTE).
   * `sessao` e `primeira_data`: a sessão vizinha do pacote e a data que respeita o intervalo (INTERVALO_SESSOES).
   */
  | {
      ok: false;
      code: string;
      status?: string;
      ate?: string;
      minutos?: number;
      troca?: TrocaDeValor;
      sessao?: string;
      primeira_data?: string;
    };

/**
 * Impasse de travas no banco (40P01, deadlock): o Postgres derrubou uma de duas
 * operações que se esperavam. Nada foi gravado por ela; tentar de novo resolve
 * (migração 20261124002310). As funções que devolvem linha usam `try_again`.
 */
export const MENSAGEM_TENTE_DE_NOVO = "Não deu para concluir agora. Tente de novo.";

/** O erro do banco é o impasse de travas (40P01)? */
export function erroDeImpasse(e: unknown): boolean {
  return (
    typeof e === "object" && e !== null && "code" in e && (e as { code?: unknown }).code === "40P01"
  );
}

/** Duas pessoas mexendo na mesma agenda: o Postgres derrubou uma (40P01 ou 40001). */
export const MENSAGEM_AGENDA_MEXIDA = "Outra pessoa mexeu nessa agenda agora. Tente de novo.";

/** O erro é o impasse (40P01) ou a falha de serialização (40001) de duas gravações juntas. */
export function ehConflitoDeGravacaoNaAgenda(erro: unknown): boolean {
  if (erroDeImpasse(erro)) return true;
  const e = (erro ?? {}) as { code?: unknown };
  return e.code === "40001";
}

/**
 * Horário segurado por uma reserva viva do pagamento online (decisão E1): a
 * equipe não marca nem move por cima. Com a validade, diz até que horas.
 */
function mensagemDeReservaDePagamento(fuso: string, ate?: string | null): string {
  if (ate) {
    try {
      return `Horário reservado para pagamento online até ${horarioNaLoja(ate, fuso)}.`;
    } catch {
      // validade ilegível: a mensagem sem o horário
    }
  }
  return "Horário reservado para pagamento online.";
}

/**
 * Horário ocupado na agenda do Google do profissional (decisão E1, migração
 * 20261124002320): a equipe pode marcar por cima, mas só confirmando. Sem a
 * confirmação na tela, o banco recusa com este aviso.
 */
export const MENSAGEM_CONFLITO_GOOGLE =
  "Esse horário está ocupado na agenda do Google do profissional.";

/** O banco recusou só pelo Google (a equipe pode confirmar e marcar por cima)? */
export function ehConflitoGoogle(code: string | null | undefined): boolean {
  return code === "conflito_google" || code === "CONFLITO_GOOGLE";
}

/**
 * Horário fora do expediente da loja (decisão E2, migração 20261124002370): a equipe
 * pode marcar (encaixe fora de hora), mas só confirmando. A Sofia nunca.
 */
export const MENSAGEM_FORA_DO_EXPEDIENTE =
  "Esse horário está fora do expediente do estabelecimento.";

/** O banco recusou por estar fora do expediente (a equipe pode confirmar)? */
export function ehForaDoExpediente(code: string | null | undefined): boolean {
  return code === "fora_do_expediente" || code === "FORA_DO_EXPEDIENTE";
}

/** A recusa de mover que a equipe pode confirmar, com o texto próprio quando há dados para mostrar; senão null. */
export function avisoDoMover(
  r: RespostaMover,
): { motivo: "expediente" | "google" | "intervalo"; detalhe?: string } | null {
  if (r.ok) return null;
  if (ehForaDoExpediente(r.code)) return { motivo: "expediente" };
  if (ehConflitoGoogle(r.code)) return { motivo: "google" };
  if (r.code !== "INTERVALO_SESSOES") return null;
  const { sessao, primeira_data } = r;
  return {
    motivo: "intervalo",
    detalhe:
      sessao && primeira_data ? avisoDoIntervaloParaEquipe({ sessao, primeira_data }) : undefined,
  };
}

/** O que a tela mostrava quando a pessoa decidiu. Se já é outro, o banco recusa em vez de desfazer o que outra pessoa fez. */
export type VistoNaTela = { profissional: string | null; inicio: string };
export const argumentosDoVisto = (visto: VistoNaTela) => ({
  _profissional_visto: visto.profissional ?? undefined,
  _inicio_visto: visto.inicio,
});
export const MENSAGEM_OUTRA_PESSOA_MUDOU =
  "Outra pessoa já mudou este atendimento. Confira e tente de novo.";

/** Texto para cada recusa de brizu_mover_atendimento. */
export function mensagemDoMover(
  code: string,
  fuso: string,
  ate?: string | null,
  minutos?: number,
): string {
  // o horário parece livre na grade: diz que é a duração nova que não cabe
  if (minutos && (code === "HORARIO_OCUPADO" || code === "BLOQUEADO")) {
    return `Com esse profissional o atendimento leva ${minutos} minutos, e a agenda não está livre por esse tempo.`;
  }
  switch (code) {
    case "HORARIO_RESERVADO_PAGAMENTO":
      return mensagemDeReservaDePagamento(fuso, ate);
    case "OUTRA_PESSOA_MUDOU":
      return MENSAGEM_OUTRA_PESSOA_MUDOU;
    case "JA_TROCADO":
      return "Outra pessoa já fez essa troca, com outro valor. Confira o valor no atendimento.";
    case "CONFLITO_GOOGLE":
      return MENSAGEM_CONFLITO_GOOGLE;
    case "FORA_DO_EXPEDIENTE":
      return MENSAGEM_FORA_DO_EXPEDIENTE;
    case "HORARIO_OCUPADO":
      return "Horário em conflito com outro agendamento.";
    case "BLOQUEADO":
      return "Esse horário está bloqueado na agenda.";
    case "DATA_INVALIDA":
      return "Não dá para mover um agendamento para um horário que já passou.";
    case "ESTADO_INVALIDO":
      return "Este atendimento já foi encerrado e não pode ser movido.";
    case "PROFISSIONAL_INVALIDO":
      return "Esse profissional não está ativo neste estabelecimento.";
    case "PROFISSIONAL_NAO_ATENDE":
      return "Esse profissional não faz este serviço. Escolha outro profissional ou ajuste os serviços dele no cadastro.";
    case "LOJA_SOMENTE_LEITURA":
      return MENSAGEM_LOJA_SOMENTE_LEITURA;
    case "LIMITE_DO_MODO_DE_LEITURA":
      return "Enquanto o plano não é regularizado, dá para remarcar para até 30 dias à frente ou até a data que já estava marcada.";
    case "SEM_SESSAO":
      return MENSAGEM_SESSAO_EXPIRADA;
    case "NAO_ENCONTRADO":
      return "Esse agendamento não é mais deste estabelecimento ou você não pode movê-lo. A agenda foi atualizada.";
    default:
      return "Não foi possível mover o agendamento.";
  }
}

export const MENSAGEM_SESSAO_EXPIRADA = "Sua sessão expirou. Entre de novo para continuar.";

export type RespostaAgendarComPacote =
  | { ok: true; appointment_id: string; sessions_left: number }
  | { ok: false; code: string; sessao?: string; primeira_data?: string };

/**
 * Texto para cada recusa do agendamento rápido: brizu_agendar_com_pacote (com pacote)
 * e book_appointment_admin_authorized (sem pacote, códigos em inglês do banco).
 */
export function mensagemDoAgendarComPacote(
  code: string,
  fuso: string,
  ate?: string | null,
): string {
  switch (code) {
    case "horario_reservado_pagamento":
      return mensagemDeReservaDePagamento(fuso, ate);
    case "conflito_google":
      return MENSAGEM_CONFLITO_GOOGLE;
    case "fora_do_expediente":
      return MENSAGEM_FORA_DO_EXPEDIENTE;
    case "try_again":
      return MENSAGEM_TENTE_DE_NOVO;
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
      return "Esse pacote não é deste cliente neste estabelecimento.";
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
    // shop_read_only: o plano caiu entre a conferência da função autorizada e a
    // gravação (20261124002450); a book_appointment_admin devolve o código do banco
    case "LOJA_SOMENTE_LEITURA":
    case "shop_read_only":
      return MENSAGEM_LOJA_SOMENTE_LEITURA;
    case "SEM_SESSAO":
      return MENSAGEM_SESSAO_EXPIRADA;
    default:
      return "Não foi possível criar o agendamento.";
  }
}

/*
 * Desfazer chegada (migrações 20261124001950 e 20261124001970): `status` é o status
 * de antes da chegada, que o banco devolve (o pendente que a chegada confirmou
 * volta a pendente).
 */
export type RespostaDesfazerChegada =
  | { ok: true; ja_desfeita: boolean; status?: string }
  | { ok: false; code: string; status?: string };

/** Tamanho mínimo do motivo (o banco exige o mesmo em brizu_desfazer_chegada). */
export const MOTIVO_MINIMO_DESFAZER_CHEGADA = 3;

/** Texto para cada resposta de brizu_desfazer_chegada. */
export function mensagemDoDesfazerChegada(r: RespostaDesfazerChegada): {
  ok: boolean;
  texto: string;
} {
  if (r.ok) {
    if (r.ja_desfeita)
      return { ok: true, texto: "A chegada deste atendimento já tinha sido desfeita." };
    return r.status === "pending"
      ? {
          ok: true,
          texto:
            "Chegada desfeita. O atendimento voltou para pendente, como estava antes da chegada.",
        }
      : {
          ok: true,
          texto:
            "Chegada desfeita. O atendimento continua confirmado e pode ser marcado como falta.",
        };
  }
  switch (r.code) {
    case "MOTIVO_OBRIGATORIO":
      return { ok: false, texto: "Escreva o motivo para desfazer a chegada." };
    case "NAO_ENCONTRADO":
      return {
        ok: false,
        texto: "Só a dona ou a gerência do estabelecimento pode desfazer uma chegada.",
      };
    case "ENCERRADO":
      return {
        ok: false,
        texto:
          "Este atendimento já foi encerrado (concluído, cancelado ou falta): não dá para desfazer a chegada.",
      };
    case "LOJA_SOMENTE_LEITURA":
      return { ok: false, texto: MENSAGEM_LOJA_SOMENTE_LEITURA };
    case "SEM_SESSAO":
      return { ok: false, texto: MENSAGEM_SESSAO_EXPIRADA };
    default:
      return { ok: false, texto: "Não foi possível desfazer a chegada." };
  }
}
