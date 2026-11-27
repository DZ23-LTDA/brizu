import { jsonOu, type JsonNaoNulo } from "@/integrations/supabase/types-helpers";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";

// ============================================================
// Onboarding (§18) server-side + READY_TO_RECEIVE_BOOKINGS (§19).
// Estado do wizard vive em shop_onboarding_state — browser storage
// nunca é autoridade. Integrações opcionais não bloqueiam ready (§19).
// ============================================================

const uuid = z.string().uuid();

export const ONBOARDING_STEPS = [
  "business",
  "segments",
  "services",
  "professionals",
  "schedule",
  "public_booking",
  "slug",
  "integrations",
  "completion",
] as const;

const stepEnum = z.enum(ONBOARDING_STEPS);

/** Estado atual do wizard (cria default se não existir) + ready flag. */
export const getOnboardingState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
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

/** Avança/salva passo do wizard (autoridade servidor). */
export const saveOnboardingStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      currentStep: (typeof ONBOARDING_STEPS)[number];
      completedSteps?: (typeof ONBOARDING_STEPS)[number][];
      integrationsState?: Json;
    }) =>
      z
        .object({
          shopId: uuid,
          currentStep: stepEnum,
          completedSteps: z.array(stepEnum).max(ONBOARDING_STEPS.length).optional(),
          integrationsState: z.custom<Json>().optional(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const insert: {
      shop_id: string;
      current_step: string;
      completed_steps?: JsonNaoNulo;
      integrations_state?: JsonNaoNulo;
      updated_at: string;
    } = {
      shop_id: data.shopId,
      current_step: data.currentStep,
      updated_at: new Date().toISOString(),
    };
    if (data.completedSteps) insert.completed_steps = jsonOu(data.completedSteps, []);
    if (data.integrationsState) insert.integrations_state = jsonOu(data.integrationsState, {});
    const { error } = await context.supabase
      .from("shop_onboarding_state")
      .upsert(insert, { onConflict: "shop_id" });
    if (error) throw error;
    return { ok: true as const, currentStep: data.currentStep };
  });

/** Conclui o wizard somente se READY_TO_RECEIVE_BOOKINGS (§19: servidor é autoridade). */
export const completeOnboarding = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shopId,
      _user_id: context.userId,
    });
    if (memberErr) throw memberErr;
    if (isMember !== true) throw new Error("forbidden");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: readyRows, error: readyErr } = await supabaseAdmin.rpc(
      "shop_ready_for_bookings",
      {
        _shop_id: data.shopId,
      },
    );
    if (readyErr) throw readyErr;
    const readyRow = Array.isArray(readyRows) ? readyRows[0] : readyRows;
    if (!readyRow?.ready) {
      return {
        ok: false as const,
        code: "NOT_READY",
        missing: (readyRow?.missing as string[]) ?? [],
      };
    }
    /*
     * O carimbo NÃO pode ser escrito pelo cliente.
     *
     * `private.protect_barber_onboarding_completion` levanta, em todo update em
     * que `onboarding_completed_at` muda e `current_user` não é
     * postgres/supabase_admin/service_role:
     *   `onboarding completion is server managed` — ERRCODE 42501
     * que o PostgREST devolve como HTTP 403.
     *
     * Esta função fazia `.update()` direto em `shops` (e um upsert separado em
     * `shop_onboarding_state`). Trocado pela RPC `complete_barber_onboarding`,
     * que já existe e faz MAIS:
     *   - SECURITY DEFINER (o trigger permite, porque current_user é o dono)
     *   - exige `owner_id = auth.uid()` e `business_type = 'barbearia'`
     *   - advisory lock por loja (evita corrida com outro fluxo de conclusão)
     *   - revalida `barber_onboarding_readiness` no servidor
     *   - faz o carimbo e o `shop_onboarding_state` na MESMA transação, com
     *     `coalesce` (idempotente) — antes eram duas escritas separadas, então
     *     uma falha no meio deixava estado parcial
     */
    const { error: completeErr } = await context.supabase.rpc(
      "complete_barber_onboarding" as never,
      { _shop_id: data.shopId } as never,
    );
    if (completeErr) throw completeErr;
    return { ok: true as const, code: "ONBOARDING_COMPLETE", missing: [] };
  });

/** Disponibilidade de slug (sem vazar quem possui). */
export const checkSlugAvailability = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { slug: string }) =>
    z
      .object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, "invalid_slug") })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: existing, error } = await context.supabase
      .from("shops")
      .select("id")
      .eq("slug", data.slug)
      .maybeSingle();
    if (error) throw error;
    return { available: existing == null };
  });
