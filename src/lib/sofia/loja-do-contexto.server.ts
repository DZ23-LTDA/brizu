import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** A leitura falhou agora: erro, e não `null`, para o cache do turno não guardar a falha por minutos. */
export class LojaIndisponivelError extends Error {}

/**
 * Nome e fuso da loja da conversa, para o relógio da Sofia. `shops` só é legível pela equipe: com a sessão
 * do cliente a linha vinha vazia, o fuso também, e o chat respondia sempre "indisponível" (R64, V27).
 *
 * Usa a chave de serviço: chame só DEPOIS de conferir o vínculo da pessoa com esta loja. Devolve só estas
 * duas colunas.
 */
export async function lojaDoContexto(
  shopId: string,
): Promise<{ name: string; timezone: string | null } | null> {
  const { data, error } = await supabaseAdmin
    .from("shops")
    .select("name, timezone")
    .eq("id", shopId)
    .maybeSingle();
  if (error) throw new LojaIndisponivelError("loja_indisponivel");
  return data;
}
