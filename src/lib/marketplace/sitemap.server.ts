/**
 * Leitura do sitemap do marketplace no banco. Só o servidor carrega este
 * módulo (o handler da rota /sitemap.xml o importa dentro do GET): ele usa a
 * chave de serviço, porque a consulta tem EXECUTE só para service_role.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { CURRENT_VERTICAL } from "./current-vertical";
import { SLUGS_RESERVADOS } from "@/lib/loja/slugs-reservados";
import {
  type AvisoDoSitemap,
  buildMarketplaceSitemapEntries,
  FalhaAoMontarSitemap,
  lerRespostaDoSitemap,
  MAXIMO_DE_LUGARES,
  MAXIMO_DE_PERFIS,
  type SitemapEntry,
} from "./sitemap";

/**
 * Perfis com página e cidades/UFs da vitrine, de UMA consulta num retrato só
 * (public.brizu_sitemap_do_marketplace, R22). Só a falha do banco vira
 * FalhaAoMontarSitemap (a rota responde 503); linha fora do contrato ou acima
 * do teto fica de fora e volta como aviso (a rota registra e serve o resto).
 */
export async function marketplaceSitemapEntries(): Promise<{
  entradas: SitemapEntry[];
  avisos: AvisoDoSitemap[];
}> {
  const { data, error } = await supabaseAdmin.rpc("brizu_sitemap_do_marketplace", {
    _tipos: [...CURRENT_VERTICAL.businessTypes],
    _maximo_de_perfis: MAXIMO_DE_PERFIS,
    _maximo_de_lugares: MAXIMO_DE_LUGARES,
    // fora antes do teto: um reservado não ocupa a vaga de um perfil com página
    _slugs_reservados: [...SLUGS_RESERVADOS],
  });
  // resposta nula sem erro também é falha de leitura (nada de 200 sem o marketplace)
  if (error || data == null) throw new FalhaAoMontarSitemap("perfis e cidades");
  const { perfis, lugares, avisos } = lerRespostaDoSitemap(data);
  return { entradas: buildMarketplaceSitemapEntries(perfis, lugares), avisos };
}
