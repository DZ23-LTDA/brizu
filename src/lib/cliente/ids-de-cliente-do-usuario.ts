import { supabase } from "@/integrations/supabase/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FichaDeCliente = { id: string; shop_id: string };

/**
 * Fichas de cliente do usuário logado, pelos DOIS vínculos: auth_user_id (o que
 * link_clients_to_auth_user preenche) e user_id (o legado). É o mesmo predicado
 * de eh_cliente_do_usuario no banco. Procurar só por user_id deixava o
 * histórico e a fidelidade vazios para quem foi vinculado pelo auth_user_id.
 *
 * `erro` verdadeiro = a leitura falhou; a tela deve avisar, não mostrar lista vazia.
 */
export async function fichasDeClienteDoUsuario(
  userId: string,
): Promise<{ fichas: FichaDeCliente[]; erro: boolean }> {
  // O id entra cru no filtro .or(): só aceita UUID, para nenhuma vírgula ou
  // parêntese mudar a expressão.
  if (!UUID.test(userId)) return { fichas: [], erro: true };
  const { data, error } = await supabase
    .from("clients")
    .select("id, shop_id")
    .or(`auth_user_id.eq.${userId},user_id.eq.${userId}`);
  if (error) return { fichas: [], erro: true };
  return { fichas: (data ?? []) as FichaDeCliente[], erro: false };
}

/** Só os ids das fichas (ver fichasDeClienteDoUsuario). */
export async function idsDeClienteDoUsuario(
  userId: string,
): Promise<{ ids: string[]; erro: boolean }> {
  const { fichas, erro } = await fichasDeClienteDoUsuario(userId);
  return { ids: fichas.map((f) => f.id), erro };
}
