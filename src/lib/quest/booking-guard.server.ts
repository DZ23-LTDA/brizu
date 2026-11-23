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

export interface SlotAvailability {
  available: boolean;
  reason: "ok" | "google_busy" | "invalid_window";
  conflict?: { start: string; end: string; source: string };
}

export async function assertSlotAvailable(
  professionalId: string,
  startsAt: string,
  endsAt: string,
): Promise<SlotAvailability> {
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { available: false, reason: "invalid_window" };
  }

  // Sobreposição com busy blocks persistidos (sync/reconcile do Google).
  const { data: blocks } = await supabaseAdmin
    .from("calendar_busy_blocks")
    .select("start_time, end_time, source")
    .eq("professional_id", professionalId)
    .lt("start_time", endsAt)
    .gt("end_time", startsAt)
    .limit(1);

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

  // Busy ao vivo do Google (best-effort; falha de rede não bloqueia o fluxo —
  // a constraint do banco continua sendo a última linha de defesa).
  try {
    const { fetchGoogleBusy } = await import("./google-calendar-api.server");
    const busy = await fetchGoogleBusy(professionalId, startsAt, endsAt);
    const hit = busy.find((b) => b.start < endsAt && b.end > startsAt);
    if (hit) {
      return {
        available: false,
        reason: "google_busy",
        conflict: { start: hit.start, end: hit.end, source: hit.source },
      };
    }
  } catch {
    /* best-effort */
  }

  return { available: true, reason: "ok" };
}
