/**
 * Relatórios lidos por uma rotina do banco (R63, migração 20261124003154). A tela não conta nem
 * soma linhas: a API corta qualquer lista em 1.000, e os números saíam menores sem aviso.
 */
import { supabase } from "@/integrations/supabase/client";

type LinhaDoRanking = { nome: string | null; quantidade: number; centavos: number };

export type RelatorioDaLoja = {
  /** do período; `concluidos_centavos` é o preço dos concluídos, não a receita do livro */
  atendimentos: {
    total: number;
    concluidos: number;
    cancelados: number;
    faltas: number;
    concluidos_centavos: number;
  };
  /**
   * finance_entries do período. `despesas_centavos` traz as devoluções dentro; `devolucoes_centavos`
   * é a parte dela (ausente = banco sem a 20261124003162)
   */
  livro: { receitas_centavos: number; despesas_centavos: number; devolucoes_centavos?: number };
  /** os 5 maiores do período */
  servicos: LinhaDoRanking[];
  /** os 10 maiores do período */
  profissionais: LinhaDoRanking[];
  /** `novos` é do período; o resto, do histórico inteiro da loja */
  clientes: {
    total: number;
    novos: number;
    com_historico: number;
    voltaram: number;
    /** sem visita há mais de 90 dias */
    perdidos: number;
    gasto_medio_centavos: number;
  };
};

/** `de` e `ate` são dias (AAAA-MM-DD) no relógio da loja, os dois incluídos. */
export async function lerRelatorio(
  loja: string,
  de: string,
  ate: string,
): Promise<RelatorioDaLoja> {
  const { data, error } = await supabase.rpc("brizu_relatorio_da_loja", {
    _shop_id: loja,
    _de: de,
    _ate: ate,
  });
  if (error) throw error;
  return data as unknown as RelatorioDaLoja;
}
