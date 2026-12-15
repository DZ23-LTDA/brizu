/**
 * Thin client wrappers for the `hold_slot` / `release_hold` RPCs.
 *
 * Use during the booking wizard / Sofia checkout to reserve a slot for a
 * short window (default 90s) while the user finalizes the booking. This
 * prevents two clients from grabbing the same slot at the same time.
 *
 * Cleanup of expired holds runs every 5 minutes via pg_cron
 * (`cleanup-appointment-holds` → `public.cleanup_expired_appointment_holds`).
 */
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";

export interface HoldSlotInput {
  shopId: string;
  professionalId: string;
  serviceId?: string | null;
  clientId?: string | null;
  startsAt: string; // ISO
  endsAt: string; // ISO
  ttlSeconds?: number; // 15..600
}

export interface HoldSlotResult {
  ok: boolean;
  holdId: string | null;
  expiresAt: string | null;
  error: string | null;
}

export async function holdSlot(input: HoldSlotInput): Promise<HoldSlotResult> {
  // sem o pedaço do cliente, é uma recusa como as outras (o contrato não rejeita)
  const supabase = await carregarSupabase().catch(() => null);
  if (!supabase) {
    return {
      ok: false,
      holdId: null,
      expiresAt: null,
      error: "Não foi possível reservar este horário agora. Verifique a conexão e tente de novo.",
    };
  }
  const { data, error } = await supabase.rpc("hold_slot", {
    _shop_id: input.shopId,
    _professional_id: input.professionalId,
    _service_id: (input.serviceId ?? null) as unknown as string,
    _client_id: (input.clientId ?? null) as unknown as string,
    _starts_at: input.startsAt,
    _ends_at: input.endsAt,
    _ttl_seconds: input.ttlSeconds ?? 90,
  });
  if (error) {
    return { ok: false, holdId: null, expiresAt: null, error: error.message };
  }
  const row = Array.isArray(data) ? data[0] : data;
  return {
    ok: Boolean(row?.ok),
    holdId: (row?.hold_id as string | null) ?? null,
    expiresAt: (row?.expires_at as string | null) ?? null,
    error: (row?.error as string | null) ?? null,
  };
}

export async function releaseHold(holdId: string): Promise<boolean> {
  // sem o pedaço do cliente, devolve false (o hold expira sozinho pelo cron)
  const supabase = await carregarSupabase().catch(() => null);
  if (!supabase) return false;
  const { data, error } = await supabase.rpc("release_hold", { _hold_id: holdId });
  if (error) return false;
  return Boolean(data);
}
