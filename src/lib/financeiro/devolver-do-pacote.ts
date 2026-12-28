import { supabase } from "@/integrations/supabase/client";
import {
  lerDevolucao,
  lerRespostaDaDevolucao,
  type DevolucaoDoBanco,
  type RespostaDaDevolucao,
} from "@/lib/financeiro/devolver-no-balcao";

/**
 * Devolver ao cliente o valor de um pacote (migração 20261124003519). A conta, quem pode e o que segura vêm do banco;
 * devolver cancela o pacote na mesma transação.
 */

const plural = (n: number, um: string, varios: string) => (n === 1 ? um : `${n} ${varios}`);

export const TEXTOS_DO_PACOTE = {
  horarios: (n: number) =>
    `Há ${plural(n, "um horário marcado", "horários marcados")} com este pacote. Conclua ou cancele na Agenda antes de devolver o valor.`,
  faltas: (n: number) =>
    `${n === 1 ? "Uma falta conta" : `${n} faltas contam`} como sessão usada nesta conta. Se quiser devolver esse valor, mude o valor e escreva o motivo.`,
  comissao: "A comissão das sessões usadas não muda.",
  cancela: "Devolver cancela o pacote: as sessões que sobram deixam de valer.",
  outroValor: "O valor é diferente do sugerido: escreva o motivo, com pelo menos 3 letras.",
  desfeito: (dePe: number) =>
    dePe > 1
      ? "Há outra devolução deste pacote: ele continua cancelado."
      : "O pacote volta a ficar como estava antes.",
};

const RECUSAS: Record<string, string> = {
  HORARIO_MARCADO:
    "Há horário marcado com este pacote. Conclua ou cancele na Agenda antes de devolver o valor.",
  MOTIVO_OBRIGATORIO: "O valor sugerido mudou. Confira a conta e escreva o motivo se for outro.",
  SEM_RECEITA: "Esta venda não teve cobrança: não há valor a devolver.",
};

export async function lerDevolucoesDoPacote(pacoteId: string) {
  const { data, error } = await supabase.rpc("brizu_devolucoes_do_pacote", {
    _client_package_id: pacoteId,
  });
  if (error) throw error;
  const r = data as {
    pode_devolver: boolean;
    conta: {
      pago_cents: number;
      usadas: number;
      total: number;
      usado_cents: number;
      faltas: number;
      devolvido_cents: number;
      sugerido_cents: number;
      saldo_cents: number;
      formas: { forma: string; resta_cents: number }[];
    } | null;
    horarios: { id: string; inicio: string; servico: string | null }[];
    devolucoes: DevolucaoDoBanco[];
  };
  return {
    podeDevolver: r.pode_devolver,
    conta: r.conta && {
      pago: r.conta.pago_cents,
      usadas: r.conta.usadas,
      total: r.conta.total,
      usado: r.conta.usado_cents,
      faltas: r.conta.faltas,
      devolvido: r.conta.devolvido_cents,
      sugerido: r.conta.sugerido_cents,
      saldo: r.conta.saldo_cents,
      // a de maior valor vem primeiro; é por ela que o dinheiro volta, se ainda restar nela
      forma: r.conta.formas.find((f) => f.resta_cents > 0)?.forma ?? null,
    },
    horarios: r.horarios,
    devolucoes: r.devolucoes.map(lerDevolucao),
  };
}

export async function devolverDoPacote(pedido: {
  pacoteId: string;
  centavos: number;
  forma: string;
  /** vazio só quando o valor é o sugerido */
  motivo: string;
  chave: string;
  ciente?: boolean;
}): Promise<RespostaDaDevolucao> {
  const resposta = await supabase.rpc("brizu_devolver_do_pacote", {
    _client_package_id: pedido.pacoteId,
    _valor_cents: pedido.centavos,
    _forma: pedido.forma,
    _motivo: pedido.motivo,
    _chave: pedido.chave,
    ...(pedido.ciente ? { _ciente: true } : {}),
  });
  return lerRespostaDaDevolucao(resposta, pedido, {
    desta: "deste pacote",
    nesta: "neste pacote",
    recusas: RECUSAS,
  });
}
