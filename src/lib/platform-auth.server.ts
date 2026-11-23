/**
 * Shared platform admin guard. Server-only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types-helpers";

export type TypedSupabase = SupabaseClient<Database>;

export async function assertSuperAdmin(supabase: TypedSupabase, userId: string): Promise<void> {
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: userId,
    _role: "super_admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: super_admin only");
}

/**
 * Variante booleana, para caminhos que respondem `forbidden` em vez de lançar.
 *
 * O erro NÃO é silenciado: uma falha de RPC vira exceção, e não um `false`
 * indistinguível de "não é admin".
 */
export async function isSuperAdmin(supabase: TypedSupabase, userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: userId,
    _role: "super_admin",
  });
  if (error) throw new Error(error.message);
  return data === true;
}
