/**
 * Atendimentos concluídos que ficaram sem comissão (20261124003516): o profissional vê os próprios e pede; a dona e a sócia
 * veem quantos são, por motivo, e respondem. O motivo, o prazo e o limite são decididos no banco.
 */
import { supabase } from "@/integrations/supabase/client";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";

/** Como o profissional e a dona leem cada motivo. */
export const MOTIVOS_SEM_COMISSAO = {
  servico_zero: "O serviço está com 0% de comissão",
  sem_percentual: "Nem o serviço nem o profissional têm percentual",
  sem_preco: "O atendimento foi concluído sem preço",
  pacote_sem_valor: "O pacote foi vendido sem valor",
  pacote_desligado: "Sessão de pacote não gera comissão neste estabelecimento",
  clube_sem_valor: "O uso do clube ficou sem valor",
  clube_desligado: "Uso do clube não gera comissão neste estabelecimento",
  na_epoca: "Não havia percentual quando o atendimento foi concluído",
} as const;
export type MotivoSemComissao = keyof typeof MOTIVOS_SEM_COMISSAO;

export type PedidoDeComissao = {
  id: number;
  /** "criada" some da lista junto com o atendimento; "encerrado": o atendimento foi desfeito antes da resposta */
  situacao: "aberto" | "retirado" | "mantido" | "criada" | "encerrado";
  texto: string | null;
  aberto_em: string;
  resposta: string | null;
  respondido_em: string | null;
  respondido_por: string | null;
};

export type AtendimentoSemComissao = {
  atendimento: string;
  /** "DD/MM/AAAA HH:MM" no relógio do estabelecimento */
  dia: string;
  servico: string | null;
  base_centavos: number;
  motivo: MotivoSemComissao;
  pode_pedir: boolean;
  pedidos: PedidoDeComissao[];
};

export type PedidoParaResponder = {
  id: number;
  profissional: string;
  dia: string;
  servico: string | null;
  /** nulos quando a comissão já nasceu por outro caminho */
  base_centavos: number | null;
  motivo: MotivoSemComissao | null;
  /** o percentual cadastrado hoje sobre o valor do atendimento; nulo sem percentual */
  sugestao_centavos: number | null;
  texto: string | null;
  aberto_em: string;
};

export type SemComissaoDaLoja = {
  por_motivo: Array<{ motivo: MotivoSemComissao; quantos: number }>;
  pedidos: PedidoParaResponder[];
};

const RECUSAS: Record<string, string> = {
  fora_da_lista: "Este atendimento já tem comissão, foi desfeito ou passou de 90 dias.",
  sem_valor: "Este atendimento não tem valor: não há sobre o que calcular a comissão.",
  ja_aberto: "Você já pediu esta comissão. Aguarde a resposta.",
  limite: "Este pedido já foi respondido duas vezes. Fale com a dona do estabelecimento.",
  ja_respondido: "Este pedido já foi respondido ou retirado.",
  ja_tem: "Este atendimento já tem comissão, ou foi desfeito.",
  atendimento_mudou: "O atendimento mudou de profissional depois do pedido. Mantenha sem comissão.",
};

function conferirResposta(data: unknown) {
  const { ok, code } = data as { ok: boolean; code?: string };
  if (!ok) throw new ErroComMensagemPronta(RECUSAS[code ?? ""] ?? "Não foi possível registrar.");
}

export async function lerMeusSemComissao(
  loja: string,
): Promise<{ total: number; itens: AtendimentoSemComissao[] }> {
  const { data, error } = await supabase.rpc("brizu_sem_comissao_minhas", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as { total: number; itens: AtendimentoSemComissao[] };
}

export async function lerSemComissaoDaLoja(loja: string): Promise<SemComissaoDaLoja> {
  const { data, error } = await supabase.rpc("brizu_sem_comissao_da_loja", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as SemComissaoDaLoja;
}

export async function pedirComissao(atendimento: string, texto: string): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_pedir_comissao", {
    _appointment_id: atendimento,
    _texto: texto,
  });
  if (error) throw error;
  conferirResposta(data);
}

export async function retirarPedidoDeComissao(id: number): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_retirar_pedido_de_comissao", {
    _pedido_id: id,
  });
  if (error) throw error;
  conferirResposta({ ok: data, code: "ja_respondido" });
}

/** Com valor, cria a comissão; sem valor, mantém o atendimento sem. */
export async function responderPedidoDeComissao(
  id: number,
  resposta: string,
  centavos?: number,
): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_responder_pedido_de_comissao", {
    _pedido_id: id,
    _resposta: resposta,
    _centavos: centavos,
  });
  if (error) throw error;
  conferirResposta(data);
}

const emPorcento = (n: number) => `${n.toLocaleString("pt-BR")}%`;

/** Embaixo do campo de comissão do serviço. `daEquipe` nulo: ainda não se sabe o percentual de ninguém. */
export function fraseDaComissao(
  percentual: number | null | undefined,
  daEquipe: readonly number[] | null,
): string {
  if (percentual === 0) return "Com 0%, este serviço não gera comissão para ninguém.";
  if (percentual != null) return "Vale para qualquer profissional que fizer este serviço.";
  const vazio = "Vazio: usa o percentual de cada profissional";
  if (!daEquipe || daEquipe.length === 0) return `${vazio}.`;
  const menor = Math.min(...daEquipe);
  const maior = Math.max(...daEquipe);
  if (maior === 0) {
    return "Ninguém da equipe tem percentual: vazio, este serviço não vai gerar comissão.";
  }
  if (menor === 0) return `${vazio}. Quem está com 0% não recebe comissão.`;
  return menor === maior
    ? `${vazio} (${emPorcento(menor)}).`
    : `${vazio} (de ${emPorcento(menor)} a ${emPorcento(maior)}).`;
}
