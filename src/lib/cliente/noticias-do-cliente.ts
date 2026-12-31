/**
 * Notícias dos estabelecimentos em que a pessoa já agendou. A política de cliente entrega também as de quem saiu
 * da vitrine: por isso só entram as lojas com perfil publicado (oculta ou suspensa não tem).
 */
import { supabase } from "@/integrations/supabase/client";
import { lerNoticias, type Noticia } from "@/lib/loja/noticias";

export type NoticiaDoCliente = Noticia & { loja: { nome: string; slug: string } };

export async function noticiasDoCliente(): Promise<NoticiaDoCliente[]> {
  const agendadas = await supabase.from("client_booked_shops").select("id");
  if (agendadas.error) throw new Error("client_shops_read_failed");
  const ids = (agendadas.data ?? []).flatMap((l) => (l.id ? [l.id] : []));
  if (ids.length === 0) return [];
  const perfis = await supabase
    .from("barber_catalog_profiles_scoped")
    .select("shop_id, name, slug")
    .in("shop_id", ids)
    .eq("published", true);
  if (perfis.error) throw new Error("catalog_profile_failed");
  const lojas = new Map(
    (perfis.data ?? []).flatMap((p) =>
      p.shop_id && p.name && p.slug ? [[p.shop_id, { nome: p.name, slug: p.slug }] as const] : [],
    ),
  );
  const noticias = await lerNoticias(supabase, [...lojas.keys()]);
  return noticias.map((n) => ({ ...n, loja: lojas.get(n.shopId)! }));
}
