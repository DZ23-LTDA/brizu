import { supabase } from "@/integrations/supabase/client";

/** O que falta aceitar (20261124003477). Quem decide é o banco: "entrar como" nunca vê pedido nenhum. */
export type MeusTermos = {
  versao: number;
  resumo: string;
  ja_aceitou: boolean;
  falta_eu: boolean;
  /** venda_para_em: quando a venda online para sem o aceite, ou parou (20261124003533). null para quem não vende online. */
  faltam_lojas: { id: string; nome: string; fuso: string; venda_para_em: string | null }[];
};
type Tela = "primeira_entrada" | "loja_nova" | "posse" | "versao_nova";

export async function lerMeusTermos(): Promise<MeusTermos | null> {
  const { data, error } = await supabase.rpc("brizu_meus_termos");
  if (error) throw error;
  return data as unknown as MeusTermos | null;
}

export const faltaAceitar = (t: MeusTermos | null): t is MeusTermos =>
  t !== null && (t.falta_eu || t.faltam_lojas.length > 0);

/** Em que momento a pessoa aceitou: vai para a linha da prova. */
export const telaDoAceite = (t: MeusTermos): Tela =>
  !t.ja_aceitou ? "primeira_entrada" : t.falta_eu ? "versao_nova" : "loja_nova";

/** Com estabelecimento, a mesma chamada grava também o aceite da pessoa. Uma por vez: o que passou fica gravado. */
export async function aceitarTermos(versao: number, tela: Tela, lojas: string[]): Promise<void> {
  for (const loja of lojas.length > 0 ? lojas : [undefined]) {
    const { error } = await supabase.rpc("brizu_aceitar_termos", {
      _versao: versao,
      _tela: tela,
      ...(loja ? { _shop_id: loja } : {}),
    });
    if (error) throw error;
  }
}
