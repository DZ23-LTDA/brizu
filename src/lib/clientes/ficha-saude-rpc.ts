/**
 * Chamadas às RPCs da ficha de saúde (`brizu_ficha_*`), pela sessão de quem está logado: o banco decide quem vê o
 * quê (dona/gestão, profissional com atendimento, recepção só o sinal). Aqui só se chama e se lê a resposta com
 * contrato (`ficha-saude.ts`); falha de rede ou resposta fora da forma vira erro, nunca uma ficha vazia.
 */
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import {
  type FichaLida,
  type GravacaoDaFicha,
  lerRespostaDaFicha,
  lerRespostaDaGravacao,
  lerRespostaDosSinais,
} from "@/lib/clientes/ficha-saude";
import type { RespostasDaFicha } from "@/lib/loja/ficha-blocos";

/** Lê a ficha do cliente (vigente, ou uma versão antiga pelo id). */
export async function lerFichaDeSaude(
  clientId: string,
  versaoId?: string,
  /** Para a página seguinte das versões: o `versoesProximo` da leitura anterior. */
  versoesAposId?: string,
): Promise<FichaLida> {
  const { data, error } = await supabase.rpc("brizu_ficha_ler", {
    _client_id: clientId,
    ...(versaoId ? { _versao_id: versaoId } : {}),
    ...(versoesAposId ? { _versoes_apos_id: versoesAposId } : {}),
  });
  if (error) throw error;
  return lerRespostaDaFicha(data);
}

/** Grava uma versão nova da ficha (a ficha é imutável: cada gravação é uma versão). */
export async function gravarFichaDeSaude(
  clientId: string,
  respostas: RespostasDaFicha,
): Promise<GravacaoDaFicha> {
  const { data, error } = await supabase.rpc("brizu_ficha_gravar", {
    _client_id: clientId,
    _respostas: respostas as unknown as Json,
  });
  if (error) throw error;
  return lerRespostaDaGravacao(data);
}

/** Quais destes clientes (até 200) têm alerta de saúde: só o sim, para o ícone do cartão da agenda. */
export async function clientesComAlertaDeSaude(clientIds: string[]): Promise<Set<string>> {
  if (clientIds.length === 0) return new Set();
  const { data, error } = await supabase.rpc("brizu_ficha_sinais", { _client_ids: clientIds });
  if (error) throw error;
  return lerRespostaDosSinais(data);
}

/** A recepção pode ler o conteúdo da ficha nesta loja? (decisão da dona) */
export async function lerLiberacaoDaRecepcao(shopId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("brizu_ficha_config_ler", { _shop_id: shopId });
  if (error) throw error;
  const r = data as { ok?: boolean; recepcao_le?: boolean } | null;
  if (!r || r.ok !== true || typeof r.recepcao_le !== "boolean")
    throw new Error("config_da_ficha_invalida");
  return r.recepcao_le;
}

/** A dona libera ou tira a leitura da recepção. Devolve o código da recusa, ou `null` quando gravou. */
export async function gravarLiberacaoDaRecepcao(
  shopId: string,
  recepcaoLe: boolean,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("brizu_ficha_config_gravar", {
    _shop_id: shopId,
    _recepcao_le: recepcaoLe,
  });
  if (error) throw error;
  const r = data as { ok?: boolean; code?: string } | null;
  if (!r) throw new Error("config_da_ficha_invalida");
  return r.ok === true ? null : (r.code ?? "ERRO");
}
