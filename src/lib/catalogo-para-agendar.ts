/**
 * Loja e serviços do agendamento público, lidos no servidor para a etapa 1 já
 * sair no HTML (G6 item 9: sem isto o título só pintava depois de três
 * consultas em fila no navegador).
 *
 * São as mesmas leituras públicas da tela (client anon, mesmas projeções). Aqui
 * só existe o caminho feliz: qualquer outra coisa (erro, tempo esgotado, loja
 * fora da vitrine ou ainda não pronta) devolve null, e a tela faz a carga dela,
 * com as recusas e mensagens de sempre. Nada é guardado em cache: preço novo ou
 * serviço desativado aparecem no pedido seguinte.
 */
import { supabase } from "@/integrations/supabase/client";
import type { Service, Shop } from "@/integrations/supabase/types-helpers";
import { logger } from "@/lib/logger";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";

export type CatalogoParaAgendar = { shop: Shop; services: Service[] };

/** É só um adiantamento: o HTML não espera o banco mais do que isto. */
export const LIMITE_CATALOGO_MS = 3_000;

export async function lerCatalogoParaAgendar(
  slug: string,
  limiteMs: number = LIMITE_CATALOGO_MS,
): Promise<CatalogoParaAgendar | null> {
  const abortar = new AbortController();
  const limite = setTimeout(() => abortar.abort(), limiteMs);
  try {
    const loja = await supabase
      .from("marketplace_shops" as never)
      .select("*")
      .eq("slug", slug)
      .in("business_type", [...CURRENT_VERTICAL.businessTypes])
      .abortSignal(abortar.signal)
      .maybeSingle();
    if (loja.error) throw loja.error;
    if (!loja.data) return null;
    const shop = loja.data as unknown as Shop;

    const [pronta, servicos] = await Promise.all([
      supabase
        .rpc("dz23_shop_ready_for_booking" as never, { _shop_id: shop.id } as never)
        .abortSignal(abortar.signal),
      supabase
        .from("public_services" as never)
        .select("*")
        .eq("shop_id", shop.id)
        .eq("active", true)
        .order("name")
        .abortSignal(abortar.signal),
    ]);
    if (pronta.error) throw pronta.error;
    if (servicos.error) throw servicos.error;
    if ((pronta.data as unknown) !== true) return null;
    return { shop, services: (servicos.data ?? []) as unknown as Service[] };
  } catch (e) {
    logger.warn("[agendar] catálogo não lido no servidor; a tela carrega no navegador", e);
    return null;
  } finally {
    clearTimeout(limite);
  }
}
