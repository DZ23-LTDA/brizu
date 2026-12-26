/** Quem emite o cupom: nome, razão social e CNPJ (20261124003427). */
import { supabase } from "@/integrations/supabase/client";

export type Emitente = {
  estabelecimento: string;
  razaoSocial: string | null;
  cnpj: string | null;
};

/** Lança quando não lê ou quando a resposta é "não pode": sem emitente não se gera cupom. */
export async function lerEmitenteDaComanda(comandaId: string): Promise<Emitente> {
  const { data, error } = await supabase.rpc("brizu_emitente_da_comanda", {
    _comanda_id: comandaId,
  });
  if (error) throw error;
  if (!data) throw new Error("emitente não lido");
  const r = data as { estabelecimento: string; razao_social: string | null; cnpj: string | null };
  return { estabelecimento: r.estabelecimento, razaoSocial: r.razao_social, cnpj: r.cnpj };
}
