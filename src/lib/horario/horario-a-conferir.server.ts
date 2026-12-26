/**
 * Horários que podem ser de quem usava o número antes (R62 3278,
 * public.brizu_horarios_a_conferir): o lembrete sai sem nome e sem link, e a
 * Sofia não os mostra nem mexe. A regra mora no banco.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

/** Sem resposta do banco, todos ficam a conferir: não mostrar é o lado seguro. */
export async function horariosAConferir(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  try {
    const { data, error } = await supabaseAdmin.rpc("brizu_horarios_a_conferir", {
      _appointment_ids: ids,
    });
    if (error || !Array.isArray(data)) throw new Error(error?.message ?? "sem_resposta");
    return new Set(data as string[]);
  } catch (e) {
    logger.warn("horário a conferir não lido", {
      erro: e instanceof Error ? e.message : String(e),
    });
    return new Set(ids);
  }
}
