/**
 * Comissões lidas e pagas por rotinas do banco (R63, migração 20261124003146). Nenhuma tela soma
 * linhas: a API corta qualquer lista em 1.000, e o total saía menor sem aviso.
 */
import { supabase } from "@/integrations/supabase/client";

export type ResumoDoProfissional = {
  id: string;
  nome: string;
  pendentes: number;
  pendente_centavos: number;
  pagas: number;
  pago_centavos: number;
};

export type ResumoDasComissoes = {
  /** instante da leitura no banco: "pagar todas" só alcança o que já existia nele */
  ate: string;
  pendente_centavos: number;
  /** maior pendência primeiro */
  profissionais: ResumoDoProfissional[];
};

export type MinhasComissoes = Omit<ResumoDoProfissional, "id" | "nome"> & {
  /** pendentes e pagas do mês corrente, no relógio da loja */
  mes_centavos: number;
  /** o mesmo, só do dia corrente. Falta enquanto o banco não tem a 20261124003464 */
  hoje_centavos?: number;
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
  /** já paga, e o atendimento deixou de estar concluído depois */
  desfeita: boolean;
  /** quem concluiu e quando, no relógio da loja. Só vêm quando a dona ou a sócia lê a lista de alguém */
  concluido_por?: string | null;
  concluido_em?: string | null;
  /** o atendimento foi concluído sem registro de chegada: informa, não acusa */
  sem_chegada?: boolean;
};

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
  situacao?: "pending" | "paid";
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
