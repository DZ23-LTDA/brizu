import { supabase } from "@/integrations/supabase/client";

/**
 * Nomes das lojas para as telas do cliente, numa consulta à parte.
 *
 * Nenhuma tabela do cliente (appointments, loyalty_accounts...) tem chave
 * estrangeira para a view marketplace_shops: o embed `shop:marketplace_shops(name)`
 * fazia o PostgREST recusar a consulta INTEIRA (PGRST200) e a tela mostrava a
 * lista vazia. A view também só traz loja visível, ativa e pronta para agendar.
 *
 * `falhou` = a leitura deu erro OU algum id voltou sem nome (loja fora da
 * vitrine): a tela mostra a lista mesmo assim e um aviso discreto.
 */
export async function nomesDasLojas(
  ids: readonly string[],
): Promise<{ nomes: Map<string, string>; falhou: boolean }> {
  const unicos = [...new Set(ids)];
  const nomes = new Map<string, string>();
  if (unicos.length === 0) return { nomes, falhou: false };
  try {
    const { data, error } = await supabase
      .from("marketplace_shops")
      .select("id, name")
      .in("id", unicos);
    for (const l of (data ?? []) as Array<{ id: string; name: string }>) nomes.set(l.id, l.name);
    return { nomes, falhou: !!error || unicos.some((id) => !nomes.has(id)) };
  } catch {
    // rejeição (rede, timeout) no rótulo não pode derrubar a lista principal
    return { nomes, falhou: true };
  }
}
