/**
 * Linha "Agendar de novo" das mensagens enviadas pelo servidor. Só sai para
 * loja publicada (marketplace_shops, a mesma leitura que o /agendar faz): o
 * link de uma loja fora dela não levaria a lugar nenhum. É um extra: se a
 * leitura falhar, a mensagem segue sem a linha.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { linhaDeAgendarDeNovo } from "@/lib/link-de-agendamento";
import { logger } from "@/lib/infra/logger";

async function slugPublicado(shopId: string): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("marketplace_shops" as never)
      .select("slug")
      .eq("id", shopId)
      .maybeSingle();
    if (error) logger.warn("link de agendar de novo: loja não lida", { erro: error.message });
    return (data as { slug: string | null } | null)?.slug ?? null;
  } catch (e) {
    logger.warn("link de agendar de novo: loja não lida", {
      erro: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

export async function linhaDeNovoParaMensagem(entrada: {
  origem: string | null;
  shopId: string;
  servicoId: string | null | undefined;
  profissionalId: string | null | undefined;
  /** uma leitura por loja numa rodada com muitas mensagens */
  slugs?: Map<string, Promise<string | null>>;
}): Promise<string | null> {
  const { origem, shopId, servicoId, profissionalId, slugs } = entrada;
  if (!origem || !servicoId || !profissionalId) return null;
  const lido = slugs?.get(shopId) ?? slugPublicado(shopId);
  slugs?.set(shopId, lido);
  return linhaDeAgendarDeNovo({ origem, slug: await lido, servicoId, profissionalId });
}
