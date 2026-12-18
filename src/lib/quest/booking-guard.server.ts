/**
 * Quest §7 — guard de disponibilidade antes de criar/confirmar agendamento.
 *
 * O double booking entre appointments DZ23 já é garantido pela constraint
 * `appointments_no_overlap` (migration 215) dentro das RPCs
 * book_appointment_admin/book_appointment_safe. Este guard adiciona a camada
 * que faltava: blocos BUSY do Google Calendar (calendar_busy_blocks) bloqueiam
 * a disponibilidade ANTES do insert, evitando agendar sobre evento pessoal.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

export interface SlotAvailability {
  available: boolean;
  reason: "ok" | "google_busy" | "invalid_window" | "check_failed";
  conflict?: { start: string; end: string; source: string };
}

export async function assertSlotAvailable(
  professionalId: string,
  startsAt: string,
  endsAt: string,
  signal?: AbortSignal,
): Promise<SlotAvailability> {
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { available: false, reason: "invalid_window" };
  }

  // Sobreposição com busy blocks persistidos (sync/reconcile do Google).
  const consultaBlocos = supabaseAdmin
    .from("calendar_busy_blocks")
    .select("start_time, end_time, source")
    .eq("professional_id", professionalId)
    .lt("start_time", endsAt)
    .gt("end_time", startsAt);
  const { data: blocks, error: erroBlocos } = await (signal
    ? consultaBlocos.abortSignal(signal).limit(1)
    : consultaBlocos.limit(1));

  // Sem conseguir ler os bloqueios não dá para afirmar que o horário está livre:
  // recusa (falha temporária) em vez de agendar por cima de um evento do Google.
  if (erroBlocos) {
    logger.error("[booking-guard] falha ao ler calendar_busy_blocks", {
      professionalId,
      code: erroBlocos.code,
    });
    return { available: false, reason: "check_failed" };
  }

  const block = (
    blocks as Array<{ start_time: string; end_time: string; source: string }> | null
  )?.[0];
  if (block) {
    return {
      available: false,
      reason: "google_busy",
      conflict: { start: block.start_time, end: block.end_time, source: block.source },
    };
  }

  // Busy ao vivo do Google (best-effort): se a API do Google falhar, valem os
  // bloqueios já sincronizados acima — recusar tudo derrubaria a agenda de quem
  // tem Google conectado a cada instabilidade do Google. A falha fica no log.
  try {
    const { fetchGoogleBusy } = await import("./google-calendar-api.server");
    const busy = await fetchGoogleBusy(professionalId, startsAt, endsAt, signal);
    if (signal?.aborted) return { available: false, reason: "check_failed" };
    const hit = busy.find((b) => b.start < endsAt && b.end > startsAt);
    if (hit) {
      return {
        available: false,
        reason: "google_busy",
        conflict: { start: hit.start, end: hit.end, source: hit.source },
      };
    }
  } catch (e) {
    // abortado pelo prazo de quem chama: não confere, não libera
    if (signal?.aborted) return { available: false, reason: "check_failed" };
    logger.warn("[booking-guard] Google ao vivo indisponível; valem os bloqueios sincronizados", {
      professionalId,
      erro: e instanceof Error ? e.message : String(e),
    });
  }

  return { available: true, reason: "ok" };
}
