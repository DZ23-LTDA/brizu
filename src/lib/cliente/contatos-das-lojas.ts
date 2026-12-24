import { supabase } from "@/integrations/supabase/client";

/** O que o cliente precisa para chegar à loja: endereço, rota e conversa. */
export type ContatoParaChegar = {
  address: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  latitude: number | null;
  longitude: number | null;
  phone: string | null;
};

/**
 * Endereço e telefone das lojas das telas do cliente, numa consulta à parte.
 *
 * Lê o perfil PÚBLICO (barber_catalog_profiles_scoped, só publicado): é o mesmo
 * dado da página da loja. Loja fora da vitrine fica sem endereço (a tela não
 * mostra "Como chegar" e o resto segue). `falhou` = a leitura deu erro (ou
 * rejeitou): a lista aparece assim mesmo, com um aviso discreto.
 */
export async function contatosDasLojas(
  ids: readonly string[],
): Promise<{ contatos: Map<string, ContatoParaChegar>; falhou: boolean }> {
  const unicos = [...new Set(ids)];
  const contatos = new Map<string, ContatoParaChegar>();
  if (unicos.length === 0) return { contatos, falhou: false };
  try {
    const { data, error } = await supabase
      .from("barber_catalog_profiles_scoped")
      .select("shop_id, address, neighborhood, city, state, latitude, longitude, phone")
      .in("shop_id", unicos)
      .eq("published", true);
    for (const l of (data ?? []) as Array<ContatoParaChegar & { shop_id: string | null }>) {
      if (l.shop_id) contatos.set(l.shop_id, l);
    }
    return { contatos, falhou: !!error };
  } catch {
    return { contatos, falhou: true };
  }
}
