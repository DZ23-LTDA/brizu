import type { supabaseAdmin } from "@/integrations/supabase/client.server";

type Admin = typeof supabaseAdmin;

/**
 * Quem pode pedir horários livres para agendar (A5): o MESMO direito que a criação do agendamento exige.
 * A regra de verdade é do banco (lock_appointment_actor_scope, que só a book_appointment_admin_authorized
 * pode chamar: o service_role não tem EXECUTE nela); esta é a sua leitura, só para decidir uma LEITURA:
 *
 *  - operação da loja: a dona (shops.owner_id) ou um membro owner, admin, manager ou reception;
 *  - o profissional, só na própria agenda: membro `professional` cujo cadastro é dele, está ativo e é o
 *    profissional pedido.
 *
 * Fica de fora de propósito o super administrador da plataforma (a escrita o aceita, com AAL2; aqui não há
 * motivo). O teste tests/unit/escopo-do-ator.test.ts confere que a lista de papéis é a mesma do SQL.
 * Devolve o escopo ou `null` (sem direito).
 */
export async function escopoDoAtorNaAgenda(
  admin: Admin,
  ator: string,
  lojaId: string,
  profissionalId: string,
): Promise<"operator" | "professional" | null> {
  const [loja, membro, profissional] = await Promise.all([
    admin.from("shops").select("owner_id").eq("id", lojaId).maybeSingle(),
    admin
      .from("shop_members")
      .select("role")
      .eq("shop_id", lojaId)
      .eq("user_id", ator)
      .maybeSingle(),
    admin
      .from("professionals")
      .select("id, user_id, active")
      .eq("id", profissionalId)
      .eq("shop_id", lojaId)
      .maybeSingle(),
  ]);
  // falha de leitura não é "sem direito": quem chama decide (erro de servidor, não 403)
  if (loja.error) throw new Error(loja.error.message);
  if (membro.error) throw new Error(membro.error.message);
  if (profissional.error) throw new Error(profissional.error.message);

  const papel = membro.data?.role ?? null;
  if (
    loja.data?.owner_id === ator ||
    (papel !== null && ["owner", "admin", "manager", "reception"].includes(papel))
  ) {
    return "operator";
  }
  if (
    papel === "professional" &&
    profissional.data?.user_id === ator &&
    profissional.data.active === true
  ) {
    return "professional";
  }
  return null;
}
