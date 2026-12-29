/**
 * Comissões lidas e pagas por rotinas do banco (R63, migração 20261124003146). Nenhuma tela soma
 * linhas: a API corta qualquer lista em 1.000, e o total saía menor sem aviso.
 */
import { supabase } from "@/integrations/supabase/client";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";

export type ResumoDoProfissional = {
  id: string;
  nome: string;
  pendentes: number;
  pendente_centavos: number;
  pagas: number;
  pago_centavos: number;
  /** com questionamento em aberto, e quantas dessas ainda estão pendentes */
  questionadas: number;
  pendentes_questionadas: number;
  /** pendentes de atendimento com dinheiro já devolvido ao cliente */
  pendentes_com_devolucao: number;
};

export type ResumoDasComissoes = {
  /** instante da leitura no banco: "pagar todas" só alcança o que já existia nele */
  ate: string;
  pendente_centavos: number;
  /** maior pendência primeiro */
  profissionais: ResumoDoProfissional[];
};

export type MinhasComissoes = Pick<
  ResumoDoProfissional,
  "pendentes" | "pendente_centavos" | "pagas" | "pago_centavos"
> & {
  /** pendentes e pagas do mês corrente, no relógio da loja */
  mes_centavos: number;
  /** o mesmo, só do dia corrente. Falta enquanto o banco não tem a 20261124003464 */
  hoje_centavos?: number;
};

/** Por que o profissional não concorda. A ordem é a da lista na tela. */
export const MOTIVOS_DO_QUESTIONAMENTO = {
  valor: "O valor está errado",
  percentual: "O percentual está errado",
  servico: "O serviço está errado",
  outro: "Outro motivo",
} as const;
export type MotivoDoQuestionamento = keyof typeof MOTIVOS_DO_QUESTIONAMENTO;

/** Uma linha do histórico: a pergunta do profissional, a resposta, ou uma correção sem pergunta. */
export type Questionamento = {
  id: number;
  /** "encerrado": a comissão foi cancelada antes da resposta */
  situacao: "aberto" | "retirado" | "mantida" | "corrigida" | "encerrado";
  motivo: MotivoDoQuestionamento | null;
  texto: string | null;
  aberto_em: string;
  resposta: string | null;
  respondido_em: string | null;
  respondido_por: string | null;
  antes_centavos: number | null;
  depois_centavos: number | null;
  /** o atendimento foi desfeito depois: não vale para o cálculo novo */
  desfeito: boolean;
};

export type Comissao = {
  id: string;
  situacao: "pending" | "paid" | "canceled";
  centavos: number;
  atendimento: string | null;
  /** "DD/MM/AAAA HH:MM" no relógio da loja */
  criada_em: string;
  paga_em: string | null;
  /** só na comissão de sessão de pacote: de onde veio o valor. Nome e sessões somem se o pacote for apagado */
  pacote: {
    nome: string | null;
    /** a ordem entre as sessões atendidas */
    sessao: number;
    sessoes: number | null;
    base_centavos: number;
    percentual: number;
  } | null;
  /** só na comissão de atendimento coberto pelo clube de assinatura */
  clube: { nome: string; base_centavos: number; percentual: number } | null;
  /** só na comissão de serviço incluído na comanda; o percentual e o valor são os do fechamento */
  servico_da_comanda: { nome: string; base_centavos: number; percentual: number } | null;
  /** já paga, e o atendimento deixou de estar concluído depois */
  desfeita: boolean;
  /** quem concluiu e quando, no relógio da loja. Só vêm quando a dona ou a sócia lê a lista de alguém */
  concluido_por?: string | null;
  concluido_em?: string | null;
  /** o atendimento foi concluído sem registro de chegada: informa, não acusa */
  sem_chegada?: boolean;
  /** nulo quando ela vale, ou foi cancelada antes de o motivo existir */
  cancelada_porque: "atendimento_desfeito" | null;
  /** o que já voltou ao cliente neste atendimento; nulo na lista das próprias */
  devolvido_centavos: number | null;
  /** diferença de uma comissão corrigida depois de paga: o dia da comissão de origem */
  diferenca_de: string | null;
  /** quem pede pode questionar esta agora (só na lista das próprias) */
  pode_questionar: boolean;
  questionamentos: Questionamento[];
};

export type FiltroDeComissoes = "pending" | "paid" | "questioned";

export type CursorDeComissoes = { antes_de: string; antes_id: string };
export type PaginaDeComissoes = { itens: Comissao[]; proximo: CursorDeComissoes | null };

export async function lerResumoDasComissoes(loja: string): Promise<ResumoDasComissoes> {
  const { data, error } = await supabase.rpc("brizu_comissoes_resumo", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as ResumoDasComissoes;
}

export async function lerMinhasComissoes(loja: string): Promise<MinhasComissoes> {
  const { data, error } = await supabase.rpc("brizu_comissoes_minhas", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as MinhasComissoes;
}

/** Se a sessão de pacote atendida gera comissão neste estabelecimento. */
export async function lerComissaoEmPacote(loja: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("shops")
    .select("comissao_em_pacote")
    .eq("id", loja)
    .single();
  if (error) throw error;
  return data.comissao_em_pacote;
}

/** Só a dona e a sócia. Vale para os próximos atendimentos concluídos. */
export async function definirComissaoEmPacote(loja: string, ligada: boolean): Promise<void> {
  const { error } = await supabase.rpc("brizu_definir_comissao_em_pacote", {
    _shop_id: loja,
    _ligada: ligada,
  });
  if (error) throw error;
}

/** Uma página, da mais nova para a mais antiga. Sem `profissional`, as próprias de quem pede. */
export async function lerPaginaDeComissoes(pedido: {
  loja: string;
  profissional?: string;
  situacao?: FiltroDeComissoes;
  cursor?: CursorDeComissoes;
  limite: number;
}): Promise<PaginaDeComissoes> {
  const { data, error } = await supabase.rpc("brizu_comissoes_lista", {
    _shop_id: pedido.loja,
    _professional_id: pedido.profissional,
    _situacao: pedido.situacao,
    _antes_de: pedido.cursor?.antes_de,
    _antes_id: pedido.cursor?.antes_id,
    _limite: pedido.limite,
  });
  if (error) throw error;
  return data as unknown as PaginaDeComissoes;
}

/** A conta que a dona confirmou não é mais a do banco: nada foi pago. */
export class ComissoesMudaram extends Error {}

/** Paga todas as pendentes do profissional que estavam no resumo, ou nenhuma. */
export async function pagarTodasAsComissoes(
  loja: string,
  ate: string,
  { id, pendentes, pendente_centavos }: ResumoDoProfissional,
): Promise<void> {
  const { error } = await supabase.rpc("brizu_comissoes_pagar_todas", {
    _shop_id: loja,
    _professional_id: id,
    _ate: ate,
    _quantidade: pendentes,
    _total_centavos: pendente_centavos,
  });
  if (error?.message === "comissoes_mudaram") throw new ComissoesMudaram();
  if (error) throw error;
}

/** Texto para cada recusa de questionar, manter ou corrigir. */
const RECUSAS: Record<string, string> = {
  cancelada: "Esta comissão foi cancelada.",
  prazo: "Passaram 90 dias: esta comissão não pode mais ser questionada por aqui.",
  ja_aberto: "Esta comissão já está questionada. Aguarde a resposta.",
  limite: "Esta comissão já foi respondida duas vezes. Fale com a dona do estabelecimento.",
  ja_respondido: "Este questionamento já foi respondido ou retirado.",
  mesmo_valor: "Este já é o valor da comissão.",
  diferenca_paga: "Esta diferença já foi paga. Use a comissão original, que soma as diferenças.",
  menor_que_o_pago:
    "O valor já pago é maior que este. O app não desconta sozinho: mantenha o valor e acerte por fora.",
};

function conferirResposta(data: unknown) {
  const { ok, code } = data as { ok: boolean; code?: string };
  if (!ok) throw new ErroComMensagemPronta(RECUSAS[code ?? ""] ?? "Não foi possível registrar.");
}

export async function questionarComissao(
  comissao: string,
  motivo: MotivoDoQuestionamento,
  texto: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_questionar_comissao", {
    _commission_id: comissao,
    _motivo: motivo,
    _texto: texto,
  });
  if (error) throw error;
  conferirResposta(data);
}

export async function retirarQuestionamento(id: number): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_retirar_questionamento", {
    _questionamento_id: id,
  });
  if (error) throw error;
  conferirResposta({ ok: data, code: "ja_respondido" });
}

export async function manterComissao(questionamento: number, resposta: string): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_manter_comissao", {
    _questionamento_id: questionamento,
    _resposta: resposta,
  });
  if (error) throw error;
  conferirResposta(data);
}

/** Devolve a diferença a pagar quando a comissão já estava paga; senão, o valor dela mudou. */
export async function corrigirComissao(
  comissao: string,
  centavos: number,
  resposta: string,
): Promise<number | null> {
  const { data, error } = await supabase.rpc("brizu_corrigir_comissao", {
    _commission_id: comissao,
    _centavos: centavos,
    _resposta: resposta,
  });
  if (error) throw error;
  conferirResposta(data);
  return (data as { diferenca_centavos: number | null }).diferenca_centavos;
}
