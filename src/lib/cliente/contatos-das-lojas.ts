import { supabase } from "@/integrations/supabase/client";
import { buscarTelefoneDaVitrine } from "@/lib/loja/telefone-da-vitrine.functions";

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
 * dado da página da loja. A lista pública não traz telefone: ele vem do servidor, um
 * estabelecimento por vez. Loja fora da vitrine fica sem endereço (a tela não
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
    const telefones = new Map<string, string | null>();
    const [{ data, error }] = await Promise.all([
      supabase
        .from("barber_catalog_profiles_scoped")
        .select("shop_id, address, neighborhood, city, state, latitude, longitude")
        .in("shop_id", unicos)
        .eq("published", true),
      ...unicos.map(async (shopId) => {
        // sem o telefone, só o "Avisar atraso" some
        const telefone = await buscarTelefoneDaVitrine({ data: { shopId } }).catch(() => null);
        telefones.set(shopId, telefone);
      }),
    ]);
    for (const { shop_id, ...l } of data ?? []) {
      if (shop_id) contatos.set(shop_id, { ...l, phone: telefones.get(shop_id) ?? null });
    }
    return { contatos, falhou: !!error };
  } catch {
    return { contatos, falhou: true };
  }
}
