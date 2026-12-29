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

/**
 * Endereço da página de agendamento da loja (/agendar/<loja>), ou null sem origem
 * ou com a loja fora do marketplace (o link não levaria a lugar nenhum). O que já se
 * sabe do pedido vai junto, como sugestão que a página confere: o dia (?data=) e o
 * serviço com o profissional (a página só usa os dois juntos; pela metade, nenhum).
 */
export async function linkDaPaginaDaLoja(
  origem: string | null,
  shopId: string,
  pedido: { servico?: string | null; profissional?: string | null; dia?: string | null } = {},
): Promise<string | null> {
  if (!origem) return null;
  const slug = await slugPublicado(shopId);
  if (!slug) return null;
  const parametros = new URLSearchParams();
  if (pedido.servico && pedido.profissional) {
    parametros.set("servico", pedido.servico);
    parametros.set("profissional", pedido.profissional);
  }
  if (pedido.dia && /^\d{4}-\d{2}-\d{2}$/.test(pedido.dia)) parametros.set("data", pedido.dia);
  // o link segue por WhatsApp: a tela final oferece voltar para lá
  if (parametros.size > 0) parametros.set("via", "whatsapp");
  const base = `${origem.replace(/\/+$/, "")}/agendar/${encodeURIComponent(slug)}`;
  return parametros.size > 0 ? `${base}?${parametros}` : base;
}
