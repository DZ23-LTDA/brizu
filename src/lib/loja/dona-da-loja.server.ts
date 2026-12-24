import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";

/**
 * Só a dona da loja: shops.owner_id ou membro com papel owner, sem admin
 * (public.brizu_dona_da_loja, a régua das telas OWNER_ONLY; migração 20261124003125).
 * Pela sessão de quem pede, antes de qualquer efeito pago ou com a chave de serviço.
 */
export async function exigirDonaDaLoja(
  supabase: TypedSupabase,
  userId: string,
  shopId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_dona_da_loja", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error) throw new Error(`owner check failed: ${error.message}`);
  if (data !== true) throw new Error("forbidden: only the shop owner");
}
