import { supabase } from "@/integrations/supabase/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_SEGURO = /^[0-9A-Za-z-]+$/;

type FichaDeCliente = {
  id: string;
  shop_id: string;
  /** falso: ligada só pelo telefone e ainda sem confirmação; a conta não lê o cadastro */
  aberta: boolean;
};

/**
 * Fichas de cliente do usuário logado, pelos DOIS vínculos: auth_user_id (o que
 * link_clients_to_auth_user preenche) e user_id (o legado). É o mesmo predicado
 * de eh_cliente_do_usuario no banco. Procurar só por user_id deixava o
 * histórico e a fidelidade vazios para quem foi vinculado pelo auth_user_id.
 *
 * Vem de brizu_minhas_fichas (3336) e não da tabela: a ficha que espera
 * confirmação não se lê, mas o id dela ainda lista os horários da própria conta.
 *
 * `erro` verdadeiro = a leitura falhou; a tela deve avisar, não mostrar lista vazia.
 */
export async function fichasDeClienteDoUsuario(
  userId: string,
): Promise<{ fichas: FichaDeCliente[]; erro: boolean }> {
  if (!UUID.test(userId)) return { fichas: [], erro: true };
  const { data, error } = await supabase.rpc("brizu_minhas_fichas");
  if (error || !Array.isArray(data)) return { fichas: [], erro: true };
  return { fichas: data as FichaDeCliente[], erro: false };
}

/**
 * Filtro `.or()` dos agendamentos do usuário como cliente: os das próprias
 * fichas (`ids`) e os que ele fez logado numa ficha que não é dele
 * (`agendado_por`, migração 20261124002330). É o mesmo predicado de
 * eh_agendamento_do_usuario no banco; a RLS de appointments confere de novo.
 * Sem o filtro, um membro da equipe veria na área de cliente os agendamentos
 * da loja inteira (a RLS da equipe também libera a leitura).
 *
 * Lança erro quando um id viria com caractere que mudaria a expressão (vírgula,
 * parêntese, aspas): a tela trata como falha de leitura, nunca consulta sem escopo.
 */
export function filtroDeAgendamentosDoUsuario(userId: string, ids: string[]): string {
  // o id e as fichas entram crus no .or(): a conta só como UUID; as fichas
  // (uuid do banco) só com letras, dígitos e hífen
  if (!UUID.test(userId) || ids.some((id) => !ID_SEGURO.test(id))) {
    throw new Error("filtro_de_agendamentos_invalido");
  }
  const partes = [`agendado_por.eq.${userId}`];
  if (ids.length > 0) partes.push(`client_id.in.(${ids.join(",")})`);
  return partes.join(",");
}

/** Só os ids das fichas (ver fichasDeClienteDoUsuario). */
export async function idsDeClienteDoUsuario(
  userId: string,
): Promise<{ ids: string[]; erro: boolean }> {
  const { fichas, erro } = await fichasDeClienteDoUsuario(userId);
  return { ids: fichas.map((f) => f.id), erro };
}
