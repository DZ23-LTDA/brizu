// Server-side RBAC check usable from beforeLoad
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuthOuSuporte } from "@/integrations/supabase/auth-middleware";

export type AppRoleStr =
  | "super_admin"
  | "owner"
  | "admin"
  | "manager"
  | "reception"
  | "professional"
  | "customer"
  | "user";

export function assertRoleSourcesAvailable(
  sources: Array<{ error: { message?: string } | null }>,
): void {
  if (sources.some(({ error }) => error)) {
    throw new Error("Não foi possível verificar suas permissões agora.");
  }
}

export const getMyRoles = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuthOuSuporte])
  .handler(async ({ context }) => {
    const [globalRoles, memberships, professionalRecords, customerRecords] = await Promise.all([
      context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
      context.supabase.from("shop_members").select("role").eq("user_id", context.userId),
      context.supabase.rpc("my_professional_records"),
      context.supabase
        .from("clients")
        .select("id")
        .or(`auth_user_id.eq.${context.userId},user_id.eq.${context.userId}`)
        .limit(1),
    ]);

    assertRoleSourcesAvailable([globalRoles, memberships, professionalRecords, customerRecords]);

    const roles = new Set<AppRoleStr>(
      (globalRoles.data ?? []).map((row) => row.role as AppRoleStr),
    );
    for (const membership of memberships.data ?? []) {
      const role = membership.role as AppRoleStr;
      if (["owner", "admin", "manager", "reception"].includes(role)) roles.add(role);
    }
    if ((professionalRecords.data ?? []).some((record) => record.active)) {
      roles.add("professional");
    }
    if ((customerRecords.data ?? []).length > 0) roles.add("customer");
    if (roles.size === 0) roles.add("user");

    return { roles: Array.from(roles) };
  });
