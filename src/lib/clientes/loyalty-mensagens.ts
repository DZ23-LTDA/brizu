import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import type { TextoDoRamo } from "@/lib/loja/ramos";
// Fidelidade: níveis e tradução das recusas do resgate.
//
// A hierarquia é a do CHECK de loyalty_accounts.tier / loyalty_rewards.min_tier
// (bronze < silver < gold < vip). As recusas vêm do redeem_reward_safe (migração
// 20261124001840 e anteriores) como texto técnico; aqui viram frases para a dona.

export const NIVEIS = ["bronze", "silver", "gold", "vip"] as const;
export type Nivel = (typeof NIVEIS)[number];

const NOME_DO_NIVEL: Record<Nivel, string> = {
  bronze: "Bronze",
  silver: "Prata",
  gold: "Ouro",
  vip: "VIP",
};

function ehNivel(valor: unknown): valor is Nivel {
  return typeof valor === "string" && (NIVEIS as readonly string[]).includes(valor);
}

/** Nome do nível para a tela; valor desconhecido aparece como veio. */
export function nomeDoNivel(nivel: string | null | undefined): string {
  return ehNivel(nivel) ? NOME_DO_NIVEL[nivel] : (nivel ?? "sem nível");
}

/** A mesma frase no painel e na recusa do servidor. */
export const NIVEIS_AINDA_NAO_SOBEM =
  "Os níveis ainda não sobem sozinhos. Por enquanto, toda recompensa vale para todos os clientes.";

/**
 * Nível mínimo acima de Bronze. Hoje nenhuma função do banco sobe o nível da conta
 * (loyalty_accounts.tier fica no padrão 'bronze'), então uma recompensa assim só vale
 * para conta com nível gravado à mão: o painel avisa e a tela do cliente só a oferece a
 * quem já tem o nível.
 */
export function nivelAcimaDeBronze(nivel: string | null | undefined): boolean {
  return ehNivel(nivel) && nivel !== "bronze";
}

/** Tipos de recompensa que só valem aplicados a um agendamento do cliente. */
export function exigeAgendamento(kind: string | null | undefined): boolean {
  return kind === "discount" || kind === "service";
}

/** Recusa do resgate (texto da RPC/servidor) em frase para a dona. */
export function mensagemDeResgate(bruta: string | null | undefined, doRamo: TextoDoRamo): string {
  const msg = (bruta ?? "").trim();
  if (!msg) return "Não foi possível fazer o resgate agora. Tente de novo.";

  if (msg === "preco_a_confirmar") {
    return "O valor final deste atendimento ainda não foi definido. Na agenda, toque em Concluir, escolha “Só gravar o valor” e volte aqui.";
  }
  const nivel = msg.match(/n[ií]vel insuficiente:\s*([^,]+),\s*necess[aá]rio\s+(\S+)/i);
  if (nivel) {
    const atual = nivel[1].trim();
    const exigido = nomeDoNivel(nivel[2]);
    return ehNivel(atual)
      ? doRamo`Esta recompensa é a partir do nível ${exigido}, e o cliente está no nível ${nomeDoNivel(atual)}.`
      : doRamo`Esta recompensa é a partir do nível ${exigido}, e o cliente ainda não tem nível no programa.`;
  }
  const saldo = msg.match(/saldo insuficiente:\s*(-?\d+)\s*pts,\s*necess[aá]rio\s+(\d+)/i);
  if (saldo) {
    return doRamo`Pontos insuficientes: o cliente tem ${saldo[1]} pontos e a recompensa custa ${saldo[2]}.`;
  }
  if (/cashback insuficiente/i.test(msg)) {
    return "Cashback insuficiente para esta recompensa.";
  }
  if (/exige um agendamento/i.test(msg)) {
    return doRamo(
      "Recompensa de desconto ou serviço só vale num agendamento do cliente. Escolha o agendamento.",
    );
  }
  if (/agendamento n[aã]o est[aá] ativo/i.test(msg)) {
    return "Esse agendamento não está mais ativo (cancelado, concluído, falta ou já passou). Escolha outro.";
  }
  if (/agendamento foi cancelado ou o cliente faltou/i.test(msg)) {
    return doRamo("Esse agendamento foi cancelado ou o cliente faltou. Escolha outro.");
  }
  if (/brinde vale s[oó] para agendamento do servi[cç]o/i.test(msg)) {
    return "Este brinde só vale num agendamento do mesmo serviço da recompensa.";
  }
  if (/j[aá] n[aã]o tem valor a descontar/i.test(msg)) {
    return "Esse agendamento já não tem valor a descontar.";
  }
  if (/j[aá] existe um resgate desta recompensa neste agendamento/i.test(msg)) {
    return "Esta recompensa já foi resgatada neste agendamento. Confira a lista de resgates antes de tentar de novo.";
  }
  if (/recompensa inativa/i.test(msg)) {
    return "Esta recompensa está inativa.";
  }
  if (/servi[cç]o da recompensa indispon[ií]vel/i.test(msg)) {
    return "O serviço desta recompensa não está mais disponível.";
  }
  return mensagemDeErroParaTela(msg, "Não foi possível fazer o resgate agora. Tente de novo.");
}
