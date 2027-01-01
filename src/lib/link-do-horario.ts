/**
 * O que a página do link mostra e pede (F27-2 B1). As regras ficam no banco;
 * aqui, só os textos e a chamada à rota pública.
 */
import { recusaDoIntervalo } from "@/lib/agenda/intervalo-entre-sessoes";

export type MotivoParaNaoCancelar = "janela" | "pago_online" | "iniciado" | "loja_indisponivel";

export type HorarioDoLink = {
  loja: string;
  slug: string;
  telefone: string | null;
  whatsapp: string | null;
  endereco: string | null;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  fuso: string;
  servico: string | null;
  profissional: string | null;
  inicio: string;
  fim: string;
  confirmado: boolean;
  pode_confirmar: boolean;
  nao_cancela: MotivoParaNaoCancelar | null;
  nao_remarca: MotivoParaNaoRemarcar | null;
  /** pago on-line que ainda vale; a conta é a do banco */
  pago_online_centavos: number;
  em_contestacao: boolean;
};

type MotivoParaNaoRemarcar = MotivoParaNaoCancelar | "limite";

export type HorarioLivre = { inicio: string; rotulo: string };

export const PORQUE_NAO_CANCELA: Record<MotivoParaNaoCancelar, string> = {
  janela:
    "Falta pouco para o horário, e o estabelecimento cobra taxa para cancelar agora. Fale com ele antes de decidir.",
  pago_online:
    "Este horário tem um pagamento online. Por este link não dá para cancelar nem mudar o horário: fale com o estabelecimento.",
  iniciado: "O horário já começou. Fale com o estabelecimento.",
  loja_indisponivel: "Para cancelar este horário, fale com o estabelecimento.",
};

export const PAGAMENTO_EM_CONTESTACAO =
  "O pagamento deste horário foi contestado no cartão. Para mudar ou cancelar, fale com o estabelecimento.";

/** Só aparece quando cancelar ainda pode e remarcar não. */
export const PORQUE_NAO_REMARCA: Record<"janela" | "limite", string> = {
  janela: "Falta pouco para o horário: para remarcar, fale com o estabelecimento.",
  limite:
    "Este horário já foi remarcado duas vezes pelo link. Para mudar de novo, fale com o estabelecimento.",
};

const RECUSAS_DA_REMARCACAO: Record<string, string> = {
  slot_taken: "Esse horário acabou de ser ocupado. Escolha outro.",
  outside_business_hours: "Esse horário está fora do atendimento. Escolha outro.",
  blocked: "O estabelecimento não atende nesse horário. Escolha outro.",
  horario_reservado_pagamento: "Esse horário está reservado agora. Escolha outro.",
  invalid_date: "Esse horário já passou. Escolha outro.",
  prazo_maximo: "Essa data está longe demais. Escolha uma data mais próxima.",
  try_again: "Não deu agora. Toque de novo.",
  janela: PORQUE_NAO_REMARCA.janela,
  reschedule_window_closed: PORQUE_NAO_REMARCA.janela,
  limite: PORQUE_NAO_REMARCA.limite,
};

export function porqueNaoRemarcou(motivo: string): string {
  return (
    RECUSAS_DA_REMARCACAO[motivo] ??
    recusaDoIntervalo(motivo) ??
    "Não foi possível remarcar. Fale com o estabelecimento."
  );
}

/** O token vem depois do "#"; nada além dele. */
export function tokenDoEndereco(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("t");
  return token && /^[A-Za-z0-9_-]{20,100}$/.test(token) ? token : null;
}

export type Acao = "ver" | "confirmar" | "cancelar" | "horarios" | "remarcar";

export type RespostaDoLink =
  | { situacao: "ok"; horario: HorarioDoLink }
  | { situacao: "cancelado" }
  | { situacao: "invalido" }
  | { situacao: "horarios"; horarios: HorarioLivre[] }
  // motivo do cancelamento ou da remarcação (porqueNaoRemarcou)
  | { situacao: "recusado"; motivo: string }
  | { situacao: "espere" };

const SITUACOES = ["ok", "cancelado", "invalido", "horarios", "recusado", "espere"];

export async function chamarLink(
  acao: Acao,
  token: string,
  quando?: { dia: string } | { inicio: string },
): Promise<RespostaDoLink> {
  const resposta = await fetch("/api/public/horario", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ acao, token, ...quando }),
  });
  if (resposta.status === 429) return { situacao: "espere" };
  if (resposta.status >= 500) throw new Error("falha no servidor");
  const corpo = (await resposta.json()) as RespostaDoLink;
  // resposta de intermediário (proxy, firewall) não vira tela quebrada
  if (!SITUACOES.includes(corpo?.situacao)) throw new Error("resposta inesperada");
  return corpo;
}
