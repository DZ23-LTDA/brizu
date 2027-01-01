import { supabase } from "@/integrations/supabase/client";

/**
 * Endereço (slug) das lojas que estão recebendo agendamento pela vitrine
 * (marketplace_shops). Loja fora dela não entra: o link não levaria a lugar
 * nenhum. É um atalho: se a leitura falhar, a lista só fica sem o botão.
 */
export async function slugsParaAgendar(ids: readonly string[]): Promise<Map<string, string>> {
  const unicos = [...new Set(ids)];
  const slugs = new Map<string, string>();
  if (unicos.length === 0) return slugs;
  try {
    const { data } = await supabase
      .from("marketplace_shops" as never)
      .select("id, slug")
      .in("id", unicos);
    for (const l of (data ?? []) as Array<{ id: string; slug: string | null }>)
      if (l.slug) slugs.set(l.id, l.slug);
  } catch {
    // rejeição (rede): sem o atalho, o histórico continua
  }
  return slugs;
}
