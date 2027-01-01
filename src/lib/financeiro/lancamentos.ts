/**
 * Lançar, corrigir e cancelar no livro (migração 20261124003556). A tela não grava na tabela: dia, categoria, caixa e autor são
 * conferidos no banco, e o que passa pela gaveta muda os dois lados num ato só.
 */
import { supabase } from "@/integrations/supabase/client";
import { ERRO_PADRAO, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const FORMAS_DO_LANCAMENTO = ["cash", "pix", "credit", "debit", "other"] as const;
export type FormaDoLancamento = (typeof FORMAS_DO_LANCAMENTO)[number];
export type TipoDoLancamento = "income" | "expense";

export type DadosDoLancamento = {
  valorCents: number;
  /** AAAA-MM-DD */
  dia: string;
  forma: FormaDoLancamento;
  categoria: string | null;
  descricao: string;
};

/** `incerto`: sem resposta do banco, que pode ter gravado. A lista precisa ser relida antes de tentar de novo. */
export type ResultadoDoLancamento =
  | { ok: true }
  | { ok: false; mensagem: string; incerto: boolean };

export const DATA_ATE_HOJE = "Escolha uma data até hoje.";
export const ESCREVA_O_MOTIVO = "Escreva o motivo.";
export const SO_CATEGORIA_E_DESCRICAO =
  "Este lançamento passou por um caixa que já fechou. Só a categoria e a descrição podem mudar.";

const RECUSAS: Record<string, string> = {
  CAIXA_FECHADO: "O caixa está fechado. Abra o caixa ou diga que o dinheiro não saiu dele.",
  SO_DINHEIRO_DE_HOJE: "Pelo caixa, só em dinheiro e com a data de hoje.",
  CAIXA_JA_FECHOU: SO_CATEGORIA_E_DESCRICAO,
  DATA_FUTURA: DATA_ATE_HOJE,
  DATA_ANTIGA: "Escolha uma data de até um ano atrás.",
  ESCREVA_O_MOTIVO,
  DIGA_O_QUE_FOI: "Escreva o que foi pago.",
  VALOR_INVALIDO: "Confira o valor informado.",
  FORMA_INVALIDA: "Escolha a forma.",
  CATEGORIA_INVALIDA: "Essa categoria não está mais disponível. Escolha outra.",
  TEXTO_LONGO: "O texto passou de 300 letras. Encurte e tente de novo.",
  NAO_E_MANUAL: "Este lançamento não pode ser mudado por aqui.",
  NADA_MUDOU: "Nada mudou. Altere algum campo ou volte.",
};

async function pedir(
  pedido: PromiseLike<{ data: unknown; error: unknown }>,
): Promise<ResultadoDoLancamento> {
  try {
    const { data, error } = await pedido;
    if (error) return { ok: false, mensagem: mensagemDeErroParaTela(error), incerto: true };
    const r = data as { ok?: boolean; code?: string } | null;
    if (r?.ok) return { ok: true };
    const mensagem = r?.code && Object.hasOwn(RECUSAS, r.code) ? RECUSAS[r.code]! : ERRO_PADRAO;
    return { ok: false, mensagem, incerto: false };
  } catch (erro) {
    return { ok: false, mensagem: mensagemDeErroParaTela(erro), incerto: true };
  }
}

/** `chave` identifica o pedido: repetir com a mesma não lança de novo (chave-do-pedido.ts). */
export function lancar(
  loja: string,
  tipo: TipoDoLancamento,
  dados: DadosDoLancamento,
  peloCaixa: boolean,
  chave: string,
) {
  return pedir(
    supabase.rpc("brizu_lancar", {
      _shop_id: loja,
      _tipo: tipo,
      _valor_cents: dados.valorCents,
      _dia: dados.dia,
      _forma: dados.forma,
      // o gerador de tipos não marca parâmetro que aceita nulo
      _categoria: dados.categoria as string,
      _descricao: dados.descricao,
      _pelo_caixa: peloCaixa,
      _chave: chave,
    }),
  );
}

/** A sangria que pagou uma despesa: sai da gaveta e entra no livro, sem categoria. */
export function lancarDespesaDoCaixa(
  sessao: string,
  valorCents: number,
  descricao: string,
  chave: string,
) {
  return pedir(
    supabase.rpc("brizu_despesa_do_caixa", {
      _session_id: sessao,
      _valor_cents: valorCents,
      _descricao: descricao,
      _chave: chave,
    }),
  );
}

export function corrigirLancamento(id: string, dados: DadosDoLancamento, motivo: string) {
  return pedir(
    supabase.rpc("brizu_corrigir_lancamento", {
      _lancamento_id: id,
      _valor_cents: dados.valorCents,
      _dia: dados.dia,
      _forma: dados.forma,
      _categoria: dados.categoria as string,
      _descricao: dados.descricao,
      _motivo: motivo,
    }),
  );
}

export function cancelarLancamento(id: string, motivo: string) {
  return pedir(supabase.rpc("brizu_cancelar_lancamento", { _lancamento_id: id, _motivo: motivo }));
}

type LadoDaMudanca = {
  centavos: number;
  dia: string | null;
  forma: string | null;
  categoria: string | null;
  descricao: string | null;
};

export type LancamentoMudado = {
  id: string;
  cancelado: boolean;
  tipo: TipoDoLancamento;
  explicacao: string;
  quando: string;
  quem: string | null;
  antes: LadoDaMudanca;
  /** nulo = cancelado */
  depois: LadoDaMudanca | null;
};

/** A página que o banco entrega em brizu_lancamentos_mudados. */
export const MUDADOS_POR_PAGINA = 50;

export async function lerLancamentosMudados(
  loja: string,
  depoisDe: Pick<LancamentoMudado, "id" | "quando"> | null,
): Promise<LancamentoMudado[]> {
  const { data, error } = await supabase.rpc("brizu_lancamentos_mudados", {
    _shop_id: loja,
    _antes_de: depoisDe?.quando,
    _antes_id: depoisDe?.id,
  });
  if (error) throw error;
  return data as unknown as LancamentoMudado[];
}
