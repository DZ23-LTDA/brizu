import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";

/**
 * O estabelecimento bloqueou este número (3436)? `null` = o banco não respondeu: quem gasta IA não segue, e quem
 * guarda a mensagem do cliente não a perde por isso.
 */
export async function numeroBloqueado(
  admin: SupabaseClient<Database>,
  shopId: string,
  telefone: string,
): Promise<boolean | null> {
  const { data, error } = await admin.rpc("brizu_numero_bloqueado", {
    _shop_id: shopId,
    _telefone: telefone,
  });
  if (!error && typeof data === "boolean") return data;
  logger.error("[bloqueio] número não conferido", error, { shopId });
  return null;
}
