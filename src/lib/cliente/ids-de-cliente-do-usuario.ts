import { supabase } from "@/integrations/supabase/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fichas de cliente do usuário logado, pelos DOIS vínculos: auth_user_id (o que
 * link_clients_to_auth_user preenche) e user_id (o legado). É o mesmo predicado
 * de eh_cliente_do_usuario no banco. Procurar só por user_id deixava o
 * histórico vazio para quem foi vinculado pelo auth_user_id.
 *
 * `erro` verdadeiro = a leitura falhou; a tela deve avisar, não mostrar lista vazia.
 */
export async function idsDeClienteDoUsuario(
  userId: string,
): Promise<{ ids: string[]; erro: boolean }> {
  // O id entra cru no filtro .or(): só aceita UUID, para nenhuma vírgula ou
  // parêntese mudar a expressão.
  if (!UUID.test(userId)) return { ids: [], erro: true };
  const { data, error } = await supabase
    .from("clients")
    .select("id")
    .or(`auth_user_id.eq.${userId},user_id.eq.${userId}`);
  if (error) return { ids: [], erro: true };
  return { ids: ((data ?? []) as Array<{ id: string }>).map((c) => c.id), erro: false };
}
