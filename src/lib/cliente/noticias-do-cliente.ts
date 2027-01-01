/**
 * Notícias dos estabelecimentos em que a pessoa já agendou, mesmo os que não estão na vitrine. O de perfil escondido
 * pela plataforma o banco já não entrega (política "customers read own shop news"). Só há caminho para a página de
 * quem tem perfil publicado.
 */
import { supabase } from "@/integrations/supabase/client";
import { lerNoticias, type Noticia } from "@/lib/loja/noticias";

export type NoticiaDoCliente = Noticia & { loja: { nome: string; slug: string | null } };

export async function noticiasDoCliente(): Promise<NoticiaDoCliente[]> {
  const agendadas = await supabase.from("client_booked_shops").select("id, name").order("name");
  if (agendadas.error) throw new Error("client_shops_read_failed");
  const lojas = (agendadas.data ?? []).flatMap((l) =>
    l.id && l.name ? [{ id: l.id, nome: l.name }] : [],
  );
  if (lojas.length === 0) return [];
  const perfis = await supabase
    .from("barber_catalog_profiles_scoped")
    .select("shop_id, slug")
    .in(
      "shop_id",
      lojas.map((l) => l.id),
    )
    .eq("published", true);
  if (perfis.error) throw new Error("catalog_profile_failed");
  const paginas = new Map((perfis.data ?? []).map((p) => [p.shop_id, p.slug]));
  const porLoja = await Promise.all(
    lojas.map(async ({ id, nome }) => {
      const loja = { nome, slug: paginas.get(id) ?? null };
      return (await lerNoticias(supabase, id)).map((n) => ({ ...n, loja }));
    }),
  );
  return porLoja.flat();
}
