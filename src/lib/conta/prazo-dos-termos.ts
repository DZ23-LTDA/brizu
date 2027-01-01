import { supabase } from "@/integrations/supabase/client";
import { dataCurta } from "@/lib/clientes/data-curta";
import { diaNaLoja } from "@/lib/shop-clock";

/** O prazo para a dona aceitar os termos (20261124003533). Quem decide é o banco; aqui só se lê e se mostra. */
export type PrazoDaLoja = {
  /** null = não falta aceite que pare a venda online */
  prazo: string | null;
  parada: boolean;
  fuso: string;
  sou_a_dona: boolean;
};
export type LojaSemAceite = {
  id: string;
  nome: string;
  fuso: string;
  ultima_aceita: number | null;
  prazo: string | null;
  vende_online: boolean;
};
export type SituacaoDosTermos = {
  exigida: number;
  faltam: number;
  paradas: number;
  estabelecimentos: LojaSemAceite[];
};

export const CHAVE_DO_PRAZO = "prazo-dos-termos";
export const POR_PAGINA = 50;

export const diaDoPrazo = (prazo: string, fuso: string) => dataCurta(diaNaLoja(prazo, fuso), fuso);

/** null: quem pede não é da administração nem da recepção deste estabelecimento. */
export async function lerPrazoDaLoja(lojaId: string): Promise<PrazoDaLoja | null> {
  const { data, error } = await supabase.rpc("brizu_termos_da_loja", { _shop_id: lojaId });
  if (error) throw error;
  return data as unknown as PrazoDaLoja | null;
}

export async function lerSituacaoDosTermos(pagina: number): Promise<SituacaoDosTermos> {
  const { data, error } = await supabase.rpc("brizu_termos_situacao", { _pagina: pagina });
  if (error) throw error;
  return data as unknown as SituacaoDosTermos;
}
