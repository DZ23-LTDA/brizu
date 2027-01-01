import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuthOuSuporte } from "@/integrations/supabase/auth-middleware";

// ============================================================
// Onboarding (§18) server-side + READY_TO_RECEIVE_BOOKINGS (§19).
// Estado do wizard vive em shop_onboarding_state — browser storage
// nunca é autoridade. Integrações opcionais não bloqueiam ready (§19).
// ============================================================

const uuid = z.string().uuid();

/** Estado atual do wizard (cria default se não existir) + ready flag. */
export const getOnboardingState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuthOuSuporte])
  .validator((d: { shopId: string }) => z.object({ shopId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    // Gate de membresia ANTES do RPC admin: shop_ready_for_bookings roda como
    // service_role e vazaria o flag `ready` + a lista `missing[]` de setup de
    // QUALQUER loja para qualquer usuário logado. A leitura via RLS abaixo já
    // filtra a linha, mas não barra a chamada admin — por isso a checagem aqui.
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (memberErr) throw memberErr;
    if (isMember !== true) throw new Error("forbidden");

    const { data: row, error } = await context.supabase
      .from("shop_onboarding_state")
      .select(
        "shop_id, current_step, completed_steps, integrations_state, completed_at, updated_at",
      )
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (error) throw error;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: readyRows, error: readyErr } = await supabaseAdmin.rpc(
      "shop_ready_for_bookings",
      {
        _shop_id: data.shopId,
      },
    );
    if (readyErr) throw readyErr;
    const readyRow = Array.isArray(readyRows) ? readyRows[0] : readyRows;
    return {
      state: row ?? {
        shop_id: data.shopId,
        current_step: "business",
        completed_steps: [],
        integrations_state: {},
        completed_at: null,
        updated_at: null,
      },
      ready: Boolean(readyRow?.ready),
      missing: (readyRow?.missing as string[]) ?? [],
    };
  });
