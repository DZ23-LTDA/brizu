/**
 * Guarda da plataforma (super_admin). Só no servidor.
 *
 * REQ-TOTP-05: poder de super_admin exige o SEGUNDO FATOR no servidor, não só
 * na tela (MfaGate). A sessão precisa estar em `aal2` (claim `aal` do JWT, que
 * o requireSupabaseAuth entrega em `context.claims`). As funções recebem o
 * contexto inteiro: um chamador que esquecer as claims não compila.
 *
 * Códigos de erro exatos (a tela da plataforma os traduz):
 *   - "Forbidden: super_admin only" — a conta não tem o papel;
 *   - "mfa_required"                — tem o papel, mas a sessão não está em aal2.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types-helpers";

export type TypedSupabase = SupabaseClient<Database>;

/** O que a guarda precisa do contexto do requireSupabaseAuth. */
type ContextoDaPlataforma = {
  supabase: TypedSupabase;
  userId: string;
  /** obrigatório: esquecer as claims é erro de compilação, não recusa silenciosa */
  claims: unknown;
};

/** A sessão passou pelo segundo fator (claim `aal` = "aal2")? */
export function temSegundoFator(claims: unknown): boolean {
  return (
    typeof claims === "object" && claims !== null && (claims as { aal?: unknown }).aal === "aal2"
  );
}

/** A conta tem o papel super_admin? Falha da RPC vira exceção, nunca `false`. */
async function temPapelSuperAdmin(supabase: TypedSupabase, userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: userId,
    _role: "super_admin",
  });
  if (error) throw new Error(error.message);
  return data === true;
}

/**
 * Lança se a conta não é super_admin ou se a sessão não está em aal2.
 *
 * Com aal2, o papel é conferido pela sessão de quem chama (has_role no banco,
 * que também exige aal2: migração 20261124002100). Sem aal2, o banco já não
 * conta o papel para essa sessão; o servidor (service_role) consulta o papel só
 * para escolher a mensagem: "mfa_required" para quem é super_admin, para a tela
 * pedir o código, e "Forbidden" para quem não é.
 */
export async function assertSuperAdmin(ctx: ContextoDaPlataforma): Promise<void> {
  if (temSegundoFator(ctx.claims)) {
    if (!(await temPapelSuperAdmin(ctx.supabase, ctx.userId))) {
      throw new Error("Forbidden: super_admin only");
    }
    return;
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (await temPapelSuperAdmin(supabaseAdmin as unknown as TypedSupabase, ctx.userId)) {
    throw new Error("mfa_required");
  }
  throw new Error("Forbidden: super_admin only");
}

/**
 * Variante booleana, para caminhos que respondem `forbidden` (ou caem no escopo
 * de loja) em vez de lançar: super_admin SEM segundo fator conta como não
 * super_admin (como no banco). O erro da RPC não é silenciado.
 */
export async function isSuperAdmin(ctx: ContextoDaPlataforma): Promise<boolean> {
  if (!temSegundoFator(ctx.claims)) return false;
  return temPapelSuperAdmin(ctx.supabase, ctx.userId);
}

/**
 * O papel super_admin só vai para conta que JÁ tem o segundo fator verificado (R64-A). Sem isso, a
 * conta promovida cadastraria o próprio TOTP só com a senha: quem tivesse a senha dela viraria
 * super_admin. A pessoa ativa o fator antes, em /conta/segundo-fator.
 */
export async function exigirFatorParaSuperAdmin(
  admin: SupabaseClient<Database>,
  userId: string,
): Promise<void> {
  const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
  if (error || !data) {
    throw new Error("Não foi possível conferir o segundo fator desta conta. Tente de novo.");
  }
  if (!data.factors.some((f) => f.factor_type === "totp" && f.status === "verified")) {
    throw new Error(
      "Esta conta ainda não tem o segundo fator. Peça para a pessoa ativar em /conta/segundo-fator e tente de novo.",
    );
  }
}
