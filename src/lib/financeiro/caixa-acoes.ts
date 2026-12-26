/**
 * Abrir e movimentar o caixa. A tela não grava direto nas tabelas: autor, data e situação saem do banco, e
 * movimento só entra em caixa aberto (brizu_abrir_caixa e brizu_movimentar_caixa, migração 20261124003372).
 */

import { supabase } from "@/integrations/supabase/client";
import { ERRO_PADRAO, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/** `atualizar`: a situação do caixa mudou desde que a tela abriu; a lista precisa ser relida. */
export type ResultadoDoCaixa = { ok: true } | { ok: false; mensagem: string; atualizar: boolean };

const RECUSAS: Record<string, { mensagem: string; atualizar: boolean }> = {
  JA_ABERTO: { mensagem: "Já existe um caixa aberto. A lista foi atualizada.", atualizar: true },
  CAIXA_FECHADO: {
    mensagem: "Este caixa já foi fechado. A lista foi atualizada.",
    atualizar: true,
  },
  VALOR_INVALIDO: { mensagem: "Confira o valor informado.", atualizar: false },
  TEXTO_LONGO: {
    mensagem: "O texto passou de 500 letras. Encurte e tente de novo.",
    atualizar: false,
  },
};

function resultado({ data, error }: { data: unknown; error: unknown }): ResultadoDoCaixa {
  if (error) return { ok: false, mensagem: mensagemDeErroParaTela(error), atualizar: false };
  const r = data as { ok?: boolean; code?: string } | null;
  if (r?.ok) return { ok: true };
  const recusa = r?.code && Object.hasOwn(RECUSAS, r.code) ? RECUSAS[r.code]! : null;
  return { ok: false, ...(recusa ?? { mensagem: ERRO_PADRAO, atualizar: false }) };
}

export async function abrirCaixa(shopId: string, aberturaCents: number, observacao: string) {
  return resultado(
    await supabase.rpc("brizu_abrir_caixa", {
      _shop_id: shopId,
      _abertura_cents: aberturaCents,
      _observacao: observacao,
    }),
  );
}

export async function movimentarCaixa(
  sessionId: string,
  tipo: "sangria" | "suprimento",
  valorCents: number,
  motivo: string,
) {
  return resultado(
    await supabase.rpc("brizu_movimentar_caixa", {
      _session_id: sessionId,
      _tipo: tipo,
      _valor_cents: valorCents,
      _motivo: motivo,
    }),
  );
}
