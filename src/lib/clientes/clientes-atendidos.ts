import { supabase } from "@/integrations/supabase/client";
import type { ClienteAchado } from "@/lib/clientes/busca-de-cliente";

/** O PostgREST corta cada resposta em 1.000 linhas: a leitura vai em páginas, sem perder os antigos. */
const PAGINA = 1000;

const semAcento = (texto: string) => texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Quem este profissional já atendeu ou tem marcado, por nome. Ele não lê a tabela de clientes (telefone,
 * e-mail e observações são da equipe): os nomes vêm de client_names_for_my_appointments, que só responde
 * sobre atendimentos da própria conta. O telefone não vem, nem se procura por ele.
 */
export async function clientesAtendidos(professionalId: string): Promise<ClienteAchado[]> {
  const vistos = new Set<string>();
  for (let inicio = 0; ; inicio += PAGINA) {
    const { data, error } = await supabase
      .from("appointments")
      .select("client_id")
      .eq("professional_id", professionalId)
      .not("client_id", "is", null)
      .order("id")
      .range(inicio, inicio + PAGINA - 1);
    if (error) throw error;
    for (const a of data ?? []) if (a.client_id) vistos.add(a.client_id);
    if ((data ?? []).length < PAGINA) break;
  }
  const ids = [...vistos];
  const achados: ClienteAchado[] = [];
  for (let inicio = 0; inicio < ids.length; inicio += PAGINA) {
    const { data, error } = await supabase.rpc("client_names_for_my_appointments", {
      _client_ids: ids.slice(inicio, inicio + PAGINA),
    });
    if (error) throw error;
    for (const c of data ?? []) achados.push({ id: c.id, name: c.name, phone: null });
  }
  return achados.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export function filtrarPorNome(clientes: ClienteAchado[], termo: string): ClienteAchado[] {
  const procurado = semAcento(termo.trim());
  return procurado ? clientes.filter((c) => semAcento(c.name).includes(procurado)) : clientes;
}
