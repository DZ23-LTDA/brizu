import { supabase } from "@/integrations/supabase/client";
import type { CorrecaoDeForma } from "@/lib/financeiro/devolver-no-balcao";
import { lerCorrecao, type CorrecaoFeita, type Formas } from "@/lib/financeiro/formas-de-pagamento";

/** As formas de pagamento de um pacote vendido, e a correção delas (migração 20261124003494). */

export const POR_QUE_NAO_CORRIGE_PACOTE: Record<string, string> = {
  SEM_RECEITA: "Esta venda não teve cobrança.",
  TEM_DEVOLUCAO: "Esta venda já teve devolução ao cliente.",
  CAIXA_FECHADO: "O caixa desta venda já fechou: não é mais possível corrigir a forma.",
  OUTRO_DIA: "Só é possível corrigir a forma no dia da venda.",
  SEM_CAIXA_DA_VENDA:
    "Para incluir dinheiro, o caixa precisa estar aberto desde a hora da venda. Escolha outra forma.",
};

export async function lerPagamentoDoPacote(pacoteId: string) {
  const { data, error } = await supabase.rpc("brizu_pagamento_do_pacote", {
    _client_package_id: pacoteId,
  });
  if (error) throw error;
  const r = data as {
    formas: { forma: string; valor_cents: number }[];
    nao_corrige: string | null;
    correcoes: { antes: Formas; depois: Formas; feita_em: string; feita_por: string | null }[];
  };
  return {
    formas: r.formas.map((f) => ({ forma: f.forma, centavos: f.valor_cents })),
    naoCorrige: r.nao_corrige,
    correcoes: r.correcoes.map(
      (c): CorrecaoDeForma => ({
        antes: c.antes,
        depois: c.depois,
        feitaEm: c.feita_em,
        feitaPor: c.feita_por,
      }),
    ),
  };
}

export async function corrigirFormasDoPacote(
  pacoteId: string,
  formas: Formas,
): Promise<CorrecaoFeita> {
  return lerCorrecao(
    await supabase.rpc("brizu_corrigir_formas_do_pacote", {
      _client_package_id: pacoteId,
      _formas: formas,
    }),
    POR_QUE_NAO_CORRIGE_PACOTE,
  );
}
