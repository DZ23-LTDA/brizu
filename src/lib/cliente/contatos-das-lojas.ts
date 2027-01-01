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
  whatsapp: string | null;
};

/**
 * Endereço, telefone e WhatsApp das lojas de "Próximos agendamentos", numa consulta à parte.
 *
 * A função do banco só devolve os estabelecimentos em que a pessoa tem horário marcado e não
 * encerrado, inclusive os que estão fora da vitrine. `falhou` = a leitura deu erro (ou
 * rejeitou): a lista aparece assim mesmo, com um aviso discreto.
 */
export async function contatosDasLojas(
  ids: readonly string[],
): Promise<{ contatos: Map<string, ContatoParaChegar>; falhou: boolean }> {
  const contatos = new Map<string, ContatoParaChegar>();
  if (ids.length === 0) return { contatos, falhou: false };
  try {
    const { data, error } = await supabase.rpc("brizu_contato_das_minhas_lojas");
    for (const { shop_id, ...contato } of data ?? []) contatos.set(shop_id, contato);
    return { contatos, falhou: !!error };
  } catch {
    return { contatos, falhou: true };
  }
}
