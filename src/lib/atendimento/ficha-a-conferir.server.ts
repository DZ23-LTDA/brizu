import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

/**
 * Ficha a conferir (3279): o número ficou parado e pode ter mudado de dono. Devolve, das fichas pedidas,
 * as que esperam conferência e a partir de quando vale o que é de quem tem o número hoje. A regra é do
 * banco. Na falha, todas ficam a conferir desde agora: nada de antes sai.
 */
export async function fichasAConferir(clientIds: string[]): Promise<Map<string, string>> {
  if (clientIds.length === 0) return new Map();
  try {
    const { data, error } = await supabaseAdmin.rpc("brizu_fichas_a_conferir", {
      _client_ids: clientIds,
    });
    if (!error && Array.isArray(data)) {
      return new Map(
        (data as Array<{ client_id: string; desde: string }>).map((l) => [l.client_id, l.desde]),
      );
    }
  } catch {
    // cai no registro abaixo
  }
  logger.warn("[ficha-a-conferir] sem resposta do banco: nada de antes sai");
  const agora = new Date().toISOString();
  return new Map(clientIds.map((id) => [id, agora]));
}

/** A de uma ficha só: null = liberada. */
export async function fichaAConferirDesde(clientId: string | null): Promise<string | null> {
  if (!clientId) return null;
  return (await fichasAConferir([clientId])).get(clientId) ?? null;
}
