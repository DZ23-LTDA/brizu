import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/**
 * Pagar comissão (migração 20261124003555): a despesa é a comissão cheia, e do caixa sai só o que foi entregue. O banco confere
 * a conta mostrada, o adiantamento e a chave do pedido: repetir não paga outra vez.
 */
export const FORMAS_DE_PAGAR = ["cash", "pix", "other"] as const;
export type FormaDePagar = (typeof FORMAS_DE_PAGAR)[number];

/** O pagamento como a tela o mostrou. Se a conta mudou no banco, nada é pago. */
export type PagamentoDeComissoes = {
  profissional: string;
  nome: string;
  quantidade: number;
  total: number;
  /** quanto há de adiantamento em aberto; nulo quando não deu para ler, e aí só se paga sem desconto */
  saldo: number | null;
  /** questionadas e com dinheiro devolvido, já em frase */
  avisos?: string;
} & ({ ate: string } | { comissoes: string[] });

export type ResultadoDoPagamento =
  | { situacao: "pago" }
  /** a conta da janela já não vale: nada foi pago, e a lista tem de ser relida */
  | { situacao: "mudou"; aviso: string }
  /** dá para corrigir ou repetir na mesma janela */
  | { situacao: "recusado"; aviso: string };

const recusado = (aviso: string): ResultadoDoPagamento => ({ situacao: "recusado", aviso });
const FALHOU = "Não foi possível confirmar o pagamento. Tente de novo: nada é pago duas vezes.";

export async function pagarComissoes(
  loja: string,
  p: PagamentoDeComissoes,
  escolha: { desconto: number; forma: FormaDePagar | null; chave: string },
): Promise<ResultadoDoPagamento> {
  try {
    const { data, error } = await supabase.rpc("brizu_pagar_comissoes", {
      _shop_id: loja,
      _profissional_id: p.profissional,
      _quantidade: p.quantidade,
      _total_cents: p.total,
      _desconto_cents: escolha.desconto,
      _chave: escolha.chave,
      ...(p.saldo === null ? {} : { _saldo_cents: p.saldo }),
      ...(escolha.forma ? { _forma: escolha.forma } : {}),
      ...("ate" in p ? { _ate: p.ate } : { _comissoes: p.comissoes }),
    });
    if (error?.message === "adiantamento_mudou" || error?.message === "comissoes_mudaram") {
      return {
        situacao: "mudou",
        aviso:
          "A conta mudou e nada foi pago agora. A lista foi atualizada: confira e tente de novo.",
      };
    }
    if (error) return recusado(mensagemDeErroParaTela(error, FALHOU));
    const r = data as { ok?: boolean; code?: string } | null;
    if (r?.ok) return { situacao: "pago" };
    if (r?.code === "CAIXA_FECHADO") {
      return recusado("O caixa está fechado. Abra o caixa ou escolha outra forma.");
    }
    if (r?.code === "FORMA_INVALIDA") return recusado("Escolha a forma.");
    if (r?.code === "MUDOU") {
      return {
        situacao: "mudou",
        aviso: "Um pagamento já foi registrado por esta janela. Confira a lista.",
      };
    }
    return recusado(FALHOU);
  } catch {
    return recusado(FALHOU);
  }
}

export type ComissoesPagas = {
  /** o mês corrente e o anterior, nesta ordem, pelo dia do pagamento */
  meses: {
    mes: string;
    /** já sem o descontado de serviço devolvido */
    pago_cents: number;
    devolvida_cents: number;
    sem_despesa_cents: number;
  }[];
  /** despesas do mês com "comissão" no nome, lançadas em Entradas e saídas */
  a_mao: { quantidade: number; total_cents: number };
};

export async function lerComissoesPagas(loja: string): Promise<ComissoesPagas> {
  const { data, error } = await supabase.rpc("brizu_comissoes_pagas", { _shop_id: loja });
  if (error) throw error;
  if (!data) throw new Error("resposta vazia");
  return data as unknown as ComissoesPagas;
}
