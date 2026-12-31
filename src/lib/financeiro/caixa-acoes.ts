/**
 * Abrir, movimentar, contar e passar o caixa. A tela não grava direto nas tabelas: autor, data e situação saem do banco, e
 * movimento só entra em caixa aberto (brizu_abrir_caixa e brizu_movimentar_caixa, migração 20261124003372). O esperado só
 * vem depois de a pessoa informar o contado (migração 20261124003539).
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
  CONFIRA_PRIMEIRO: {
    mensagem: "Antes, conte o dinheiro para conferir o caixa que você recebeu.",
    atualizar: true,
  },
  JA_CONFERIDO: {
    mensagem: "Este caixa já foi conferido. A lista foi atualizada.",
    atualizar: true,
  },
  PESSOA_INVALIDA: {
    mensagem: "Essa pessoa não pode mais receber o caixa. Escolha outra.",
    atualizar: false,
  },
  EXPLIQUE: { mensagem: "Explique a diferença para continuar.", atualizar: false },
  VALOR_INVALIDO: { mensagem: "Confira o valor informado.", atualizar: false },
  TEXTO_LONGO: {
    mensagem: "O texto passou de 500 letras. Encurte e tente de novo.",
    atualizar: false,
  },
};

/** A resposta do banco como a tela a usa: certo, ou a recusa com a frase dela. */
export function resultado({ data, error }: { data: unknown; error: unknown }): ResultadoDoCaixa {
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

/** `chave` identifica o pedido: repetir com a mesma não lança de novo (chave-do-pedido.ts). */
export async function movimentarCaixa(
  sessionId: string,
  tipo: "sangria" | "suprimento",
  valorCents: number,
  motivo: string,
  chave: string,
) {
  return resultado(
    await supabase.rpc("brizu_movimentar_caixa", {
      _session_id: sessionId,
      _tipo: tipo,
      _valor_cents: valorCents,
      _motivo: motivo,
      _chave: chave,
    }),
  );
}

/** O pedido de contagem, cru: quem fecha o caixa trata cada falha de um jeito (previa-do-caixa.ts). */
export function contarCaixa(sessionId: string, contadoCents: number) {
  return supabase.rpc("brizu_contar_caixa", {
    _session_id: sessionId,
    _contado_cents: contadoCents,
  });
}

/** O esperado da resposta de contar, passar ou conferir; nulo quando ela não o traz. */
export function esperadoDaResposta(data: unknown): number | null {
  const v = (data as { esperado_cents?: unknown } | null)?.esperado_cents;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export type ResultadoDaTroca = ResultadoDoCaixa & { esperadoCents: number | null };

/** Passar e conferir. Sem resposta, o banco pode ter gravado: a lista precisa ser relida antes de tentar de novo. */
async function trocar(
  pedido: PromiseLike<{ data: unknown; error: unknown }>,
): Promise<ResultadoDaTroca> {
  try {
    const resposta = await pedido;
    const r = resultado(resposta);
    if (resposta.error && !r.ok) r.atualizar = true;
    return { ...r, esperadoCents: esperadoDaResposta(resposta.data) };
  } catch (erro) {
    return {
      ok: false,
      mensagem: mensagemDeErroParaTela(erro),
      atualizar: true,
      esperadoCents: null,
    };
  }
}

export function passarCaixa(
  sessionId: string,
  contadoCents: number,
  para: string,
  explicacao: string,
) {
  return trocar(
    supabase.rpc("brizu_passar_o_caixa", {
      _session_id: sessionId,
      _contado_cents: contadoCents,
      _para: para,
      _explicacao: explicacao,
    }),
  );
}

export function conferirCaixa(sessionId: string, contadoCents: number) {
  return trocar(
    supabase.rpc("brizu_conferir_o_caixa", {
      _session_id: sessionId,
      _contado_cents: contadoCents,
    }),
  );
}
