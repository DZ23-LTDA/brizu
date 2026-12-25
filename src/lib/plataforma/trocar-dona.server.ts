import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";

/**
 * Troca a dona da loja. É uma gravação só: na mesma transação, o gatilho da 20261124003158 tira da
 * equipe a dona anterior e põe a nova como owner (com a mesma dona, só a recoloca). Só volta sem erro com a troca confirmada.
 */
export async function trocarDonaDaLoja(
  admin: SupabaseClient<Database>,
  shopId: string,
  novaDonaId: string,
): Promise<{ anterior: string }> {
  const { data: antes, error: erroAntes } = await admin
    .from("shops")
    .select("owner_id")
    .eq("id", shopId)
    .maybeSingle();
  if (erroAntes) throw new Error(erroAntes.message);
  if (!antes) throw new Error("shop_not_found");

  const { data: trocada, error: erroTroca } = await admin
    .from("shops")
    .update({ owner_id: novaDonaId })
    .eq("id", shopId)
    // se outra troca passou na frente, esta não grava: a auditoria nunca registra a dona errada
    .eq("owner_id", antes.owner_id)
    .select("id")
    .maybeSingle();
  if (erroTroca) throw new Error(erroTroca.message);
  if (!trocada) throw new Error("shop_owner_changed");

  // a cobrança de quem saiu já está na fila, gravada na mesma transação. Aqui só se adianta: a troca não espera a
  // Stripe, e a rotina de 10 minutos repete o que falhar
  void import("@/lib/financeiro/billing/encerrar-cobranca-anterior.server")
    .then((m) => m.encerrarCobrancasPendentes(shopId))
    .catch((e) => logger.error("[cobranca-anterior] não encerrou logo após a troca", e));

  return { anterior: antes.owner_id };
}
