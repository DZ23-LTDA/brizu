// Sofia Relationship Engine — Recommendation Review (PR-039).
//
// Helper for owner/staff/super_admin to transition the status of advisory
// recommendations produced by the Relationship Action Policy (PR-037/PR-038)
// and persist an append-only audit trail.
//
// SAFETY CONTRACT (do not weaken):
//  - NEVER persists PII (phone, name, email, message, prompt, token, secret,
//    free-text). Only enums, timestamps, and ids.
//  - NEVER executes the recommendation. Pure administrative update.
//  - NEVER sends WhatsApp / campaigns / notifications to customers.
//  - All authorization is server-side.
//  - Reviewers: shop owner, management or reception (is_shop_staff), or super_admin.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types-helpers";
import type { SofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { temSegundoFator } from "@/lib/plataforma/platform-auth.server";

type SofiaRecommendationStatus = "recommended" | "completed" | "dismissed" | "expired";

type SofiaRecommendationReviewSource = "dashboard" | "api" | "cron" | "system";

type SofiaRecommendationReasonCode =
  | "completed_action_taken"
  | "completed_customer_contacted"
  | "dismissed_not_relevant"
  | "dismissed_already_handled"
  | "dismissed_low_priority"
  | "dismissed_other"
  | "expired_window_passed"
  | "expired_no_action";

const VALID_TRANSITIONS: Record<SofiaRecommendationStatus, SofiaRecommendationStatus[]> = {
  recommended: ["completed", "dismissed", "expired"],
  completed: [],
  dismissed: [],
  expired: [],
};

const VALID_REASONS_BY_STATUS: Record<
  Exclude<SofiaRecommendationStatus, "recommended">,
  ReadonlySet<SofiaRecommendationReasonCode>
> = {
  completed: new Set([
    "completed_action_taken",
    "completed_customer_contacted",
  ] as SofiaRecommendationReasonCode[]),
  dismissed: new Set([
    "dismissed_not_relevant",
    "dismissed_already_handled",
    "dismissed_low_priority",
    "dismissed_other",
  ] as SofiaRecommendationReasonCode[]),
  expired: new Set([
    "expired_window_passed",
    "expired_no_action",
  ] as SofiaRecommendationReasonCode[]),
};

type ReviewResultCode =
  | "ok"
  | "not_found"
  | "forbidden"
  | "invalid_transition"
  | "invalid_status"
  | "invalid_reason"
  | "stale_status"
  | "db_error";

interface ReviewRecommendationInput {
  recommendationId: string;
  newStatus: SofiaRecommendationStatus;
  reasonCode?: SofiaRecommendationReasonCode | null;
  reviewSource?: SofiaRecommendationReviewSource;
  reviewerUserId: string;
  /** Authorization client (RLS as caller) used to validate shop membership. */
  authClient: SupabaseClient<Database>;
  /** Claims do JWT de quem revisa: super_admin só vale com segundo fator (aal2). */
  reviewerClaims: unknown;
  tracer?: SofiaTracer;
}

interface ReviewRecommendationResult {
  ok: boolean;
  code: ReviewResultCode;
  recommendationId: string;
  previousStatus?: SofiaRecommendationStatus;
  newStatus?: SofiaRecommendationStatus;
  reviewedAt?: string;
}

function isStatus(v: unknown): v is SofiaRecommendationStatus {
  return v === "recommended" || v === "completed" || v === "dismissed" || v === "expired";
}

function isSource(v: unknown): v is SofiaRecommendationReviewSource {
  return v === "dashboard" || v === "api" || v === "cron" || v === "system";
}

export async function reviewRecommendation(
  input: ReviewRecommendationInput,
): Promise<ReviewRecommendationResult> {
  const tracer = input.tracer;
  const source: SofiaRecommendationReviewSource = isSource(input.reviewSource)
    ? input.reviewSource
    : "dashboard";
  const reasonCode = input.reasonCode ?? null;
  const t0 = Date.now();

  tracer?.emit("recommendation_review_started", {
    recommendation_id: input.recommendationId,
    new_status: input.newStatus,
    review_source: source,
    reviewer_user_id: input.reviewerUserId,
  });

  function fail(code: ReviewResultCode, previousStatus?: SofiaRecommendationStatus) {
    tracer?.emit("recommendation_review_failed", {
      recommendation_id: input.recommendationId,
      reason_code: code,
      previous_status: previousStatus ?? null,
      new_status: input.newStatus,
      review_source: source,
      duration_ms: Date.now() - t0,
      success: false,
    });
    return {
      ok: false,
      code,
      recommendationId: input.recommendationId,
      previousStatus,
      newStatus: input.newStatus,
    } satisfies ReviewRecommendationResult;
  }

  if (!isStatus(input.newStatus) || input.newStatus === "recommended") {
    return fail("invalid_status");
  }

  const validReasons = VALID_REASONS_BY_STATUS[input.newStatus];
  if (reasonCode !== null && !validReasons.has(reasonCode)) {
    return fail("invalid_reason");
  }

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // 1) Load recommendation (admin) — RLS not used so we can return a
    //    typed not_found vs forbidden after explicit membership check.
    const { data: rec, error: recErr } = await supabaseAdmin
      .from("sofia_action_recommendations")
      .select("id, shop_id, status, created_at")
      .eq("id", input.recommendationId)
      .maybeSingle();

    if (recErr) return fail("db_error");
    if (!rec) return fail("not_found");

    const previousStatus = rec.status as SofiaRecommendationStatus;
    if (!isStatus(previousStatus)) return fail("invalid_status", previousStatus);

    // 2) Quem encerra recomendação da loja: a dona, a gestão ou a recepção (is_shop_staff), ou o
    // super_admin. O profissional é membro, mas não decide pela loja inteira (R64, V19).
    const [{ data: isStaff }, { data: isAdmin }] = await Promise.all([
      input.authClient.rpc("is_shop_staff", {
        _shop_id: rec.shop_id,
        _user_id: input.reviewerUserId,
      }),
      input.authClient.rpc("has_role", {
        _user_id: input.reviewerUserId,
        _role: "super_admin",
      }),
    ]);
    // super_admin só conta com o segundo fator (REQ-TOTP-05)
    const superAdminComMfa = isAdmin === true && temSegundoFator(input.reviewerClaims);
    if (isStaff !== true && !superAdminComMfa) return fail("forbidden", previousStatus);

    // 3) Validate transition.
    const allowed = VALID_TRANSITIONS[previousStatus] ?? [];
    if (!allowed.includes(input.newStatus)) {
      return fail("invalid_transition", previousStatus);
    }

    const reviewedAt = new Date().toISOString();
    const durationSinceRecommendedMs =
      rec.created_at && Number.isFinite(Date.parse(rec.created_at))
        ? Date.now() - Date.parse(rec.created_at)
        : null;

    // 4) Update atomically with status guard to avoid races.
    // Cast to `never` because the new reviewer columns are not yet in the
    // generated types until `bun run gen:types` is executed post-migration.
    const updatePayload = {
      status: input.newStatus,
      reviewed_by: input.reviewerUserId,
      reviewed_at: reviewedAt,
      reviewed_reason_code: reasonCode,
      reviewed_source: source,
      updated_at: reviewedAt,
    };

    const { data: updated, error: updateErr } = await supabaseAdmin
      .from("sofia_action_recommendations")
      .update(updatePayload)
      .eq("id", input.recommendationId)
      .eq("status", previousStatus)
      .select("id")
      .maybeSingle();

    if (updateErr) return fail("db_error", previousStatus);
    if (!updated) return fail("stale_status", previousStatus);

    // 5) Append audit log (best-effort but expected to succeed).
    const { error: logErr } = await supabaseAdmin.from("sofia_action_review_log").insert({
      recommendation_id: input.recommendationId,
      shop_id: rec.shop_id,
      previous_status: previousStatus,
      new_status: input.newStatus,
      reviewed_by: input.reviewerUserId,
      reviewed_at: reviewedAt,
      review_source: source,
      reason_code: reasonCode,
      duration_since_recommended_ms: durationSinceRecommendedMs,
    });

    if (logErr) {
      // Update succeeded but audit failed — surface but do not roll back.
      tracer?.emit("recommendation_review_failed", {
        recommendation_id: input.recommendationId,
        previous_status: previousStatus,
        new_status: input.newStatus,
        review_source: source,
        reason_code: "audit_insert_failed",
        duration_ms: Date.now() - t0,
        success: false,
      });
    }

    tracer?.emit("recommendation_review_finished", {
      recommendation_id: input.recommendationId,
      previous_status: previousStatus,
      new_status: input.newStatus,
      review_source: source,
      reason_code: reasonCode,
      duration_ms: Date.now() - t0,
      success: true,
    });

    return {
      ok: true,
      code: "ok",
      recommendationId: input.recommendationId,
      previousStatus,
      newStatus: input.newStatus,
      reviewedAt,
    };
  } catch {
    return fail("db_error");
  }
}
