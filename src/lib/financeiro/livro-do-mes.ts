/**
 * O mês do Financeiro lido por rotinas do banco (R63, migrações 20261124003153 e 003162). A tela não soma
 * lançamentos: a API corta qualquer lista em 1.000, e o total saía menor sem aviso.
 */
import { supabase } from "@/integrations/supabase/client";
import { inicioDoMesSeguinte, somarDias } from "@/lib/shop-clock";

export type MesFinanceiro = {
  receitas_centavos: number;
  /** com as devoluções dentro */
  despesas_centavos: number;
  /** a parte das despesas que é devolução ao cliente; ausente = banco sem a 20261124003162 */
  devolucoes_centavos?: number;
  /** maior total primeiro; `categoria` e `nome` nulos são os lançamentos sem categoria */
  categorias: {
    categoria: string | null;
    nome: string | null;
    tipo: "income" | "expense";
    total_centavos: number;
    devolucoes_centavos?: number;
  }[];
};

type CursorDeLancamentos = { antes_do_dia: string; antes_de: string; antes_id: string };

export type PaginaDeLancamentos = {
  itens: {
    id: string;
    tipo: "income" | "expense";
    centavos: number;
    descricao: string | null;
    /** nome da categoria */
    categoria: string | null;
    /** AAAA-MM-DD */
    dia: string;
    /** manual = dá para corrigir; antigo = lançado à mão antes da 20261124003556; nulo = nasceu de venda, devolução ou cobrança */
    origem?: "manual" | "antigo" | null;
    categoria_id?: string | null;
    /** só no manual: a forma, quem lançou e a situação do caixa por onde passou */
    forma?: string | null;
    quem?: string | null;
    caixa?: "open" | "closed" | null;
  }[];
  proximo: CursorDeLancamentos | null;
};

/** Receitas, despesas, devoluções e total por categoria. `mes` = AAAA-MM-01; nulo = o corrente no relógio da loja. */
export async function lerMesFinanceiro(loja: string, mes: string | null): Promise<MesFinanceiro> {
  const { data, error } = await supabase.rpc("brizu_financeiro_do_mes", {
    _shop_id: loja,
    ...(mes ? { _mes: mes } : {}),
  });
  if (error) throw error;
  return data as unknown as MesFinanceiro;
}

/** A primeira página de um mês que não é o corrente: a que vem "depois" do último instante dele. */
export function inicioDaListaDoMes(mes: string): CursorDeLancamentos {
  return {
    antes_do_dia: somarDias(inicioDoMesSeguinte(mes), -1),
    antes_de: "infinity",
    antes_id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
  };
}

/** Uma página dos lançamentos do mês, do mais novo para o mais antigo. */
export async function lerLancamentosDoMes(
  loja: string,
  cursor: CursorDeLancamentos | null,
): Promise<PaginaDeLancamentos> {
  const { data, error } = await supabase.rpc("brizu_financeiro_lancamentos", {
    _shop_id: loja,
    _antes_do_dia: cursor?.antes_do_dia,
    _antes_de: cursor?.antes_de,
    _antes_id: cursor?.antes_id,
  });
  if (error) throw error;
  return data as unknown as PaginaDeLancamentos;
}
