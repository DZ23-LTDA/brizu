import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/**
 * Quem pede, diante de UM atendimento: a mesma régua do banco em
 * brizu_mudar_status_atendimento (migrações 20261124001920 e 20261124002980).
 * - "operador": a dona principal ou membro owner, admin, manager ou reception da loja
 *   (brizu_operador_da_agenda);
 * - "profissional": membro 'professional' ativo, dono da agenda DESTE atendimento
 *   (brizu_profissional_do_atendimento);
 * - null: qualquer outro, inclusive o cliente do agendamento e o profissional de outro
 *   atendimento.
 * As duas funções do banco só rodam com a chave de serviço; quem chama passa o cliente
 * de serviço e o usuário da sessão, ANTES de qualquer efeito com essa chave.
 */
export type PapelNoAtendimento = "operador" | "profissional" | null;

export async function papelNoAtendimento(
  admin: SupabaseClient<Database>,
  shopId: string,
  appointmentId: string,
  userId: string,
): Promise<PapelNoAtendimento> {
  const { data: operador, error: erroOperador } = await admin.rpc("brizu_operador_da_agenda", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (erroOperador) throw new Error(`papel_no_atendimento: ${erroOperador.message}`);
  if (operador === true) return "operador";
  const { data: profissional, error: erroProfissional } = await admin.rpc(
    "brizu_profissional_do_atendimento",
    { _appointment_id: appointmentId, _user_id: userId },
  );
  if (erroProfissional) throw new Error(`papel_no_atendimento: ${erroProfissional.message}`);
  return profissional === true ? "profissional" : null;
}
