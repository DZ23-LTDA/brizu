import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** O horário é de um profissional ausente? Sem conseguir saber, o lembrete sai como sempre. */
export async function horarioDeAusente(appointmentId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_horarios_de_ausentes", {
    _ids: [appointmentId],
  });
  if (error) {
    logger.warn("[lembrete] não deu para saber se há ausência", resumoDoErro(error));
    return false;
  }
  return Array.isArray(data) && data.includes(appointmentId);
}
