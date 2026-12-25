import { supabase } from "@/integrations/supabase/client";

/**
 * Nome e fuso das lojas para as telas do cliente, numa consulta à parte.
 *
 * Lê a view client_booked_shops (migrações 20261124001870 e 20261124003261): id, nome e fuso das lojas
 * em que o usuário logado tem agendamento como cliente, MESMO fora da vitrine.
 * A view marketplace_shops só trazia loja visível, ativa e pronta para agendar,
 * e uma loja que saiu da vitrine ficava sem nome na lista do cliente.
 *
 * Consulta à parte (não embed): appointments e loyalty_accounts não têm chave
 * estrangeira para a view; o embed fazia o PostgREST recusar a consulta INTEIRA
 * (PGRST200) e a tela mostrava a lista vazia.
 *
 * `falhou` = a leitura deu erro (ou rejeitou): a tela mostra a lista mesmo assim e
 * um aviso discreto com "Tentar de novo". Um id sem linha na view (conta de
 * pontos numa loja sem agendamento do usuário) não é falha: tentar de novo não
 * mudaria nada, então a tela usa o rótulo de reserva sem aviso.
 */
export async function nomesDasLojas(
  ids: readonly string[],
): Promise<{ nomes: Map<string, string>; fusos: Map<string, string>; falhou: boolean }> {
  const unicos = [...new Set(ids)];
  const nomes = new Map<string, string>();
  const fusos = new Map<string, string>();
  if (unicos.length === 0) return { nomes, fusos, falhou: false };
  try {
    const { data, error } = await supabase
      .from("client_booked_shops")
      .select("id, name, timezone")
      .in("id", unicos);
    for (const l of data ?? []) {
      if (l.id && l.name) nomes.set(l.id, l.name);
      if (l.id && l.timezone) fusos.set(l.id, l.timezone);
    }
    return { nomes, fusos, falhou: !!error };
  } catch {
    // rejeição (rede, timeout) no rótulo não pode derrubar a lista principal
    return { nomes, fusos, falhou: true };
  }
}
