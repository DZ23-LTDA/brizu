/** Leitura dos retratos do Gerente para a linha do tempo e a tendência, da janela inteira. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";
import type { ManagerSnapshotRow } from "@/lib/sofia/sofia-manager-timeseries.server";

const COLUNAS =
  "id,created_at,overall_score,overall_status,relationship_score,sales_score,concierge_score,ai_score,booking_score,conversation_score,cache_score,alerts_count";

/** Em ordem de data. Leitura que falha devolve vazio e registra o motivo. */
export async function lerSnapshotsDoGerente(
  db: SupabaseClient<Database>,
  desde: string,
  shopId?: string,
): Promise<ManagerSnapshotRow[]> {
  const { data, error } = await lerTudoPorId<ManagerSnapshotRow & { id: string }>(() => {
    const q = db.from("sofia_manager_snapshots").select(COLUNAS).gte("created_at", desde);
    return shopId ? q.eq("shop_id", shopId) : q;
  });
  if (data === null) {
    logger.error("[sofia-gerente] falha ao ler os retratos", error);
    return [];
  }
  return data.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}
