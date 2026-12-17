// Sofia Relationship Engine — Recommendation Review server function (PR-039).
//
// Authenticated server endpoint that transitions a recommendation's status
// (`recommended` → `completed | dismissed | expired`) and writes an
// append-only audit row. Strictly administrative: no PII written, no
// customer interaction triggered.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const ReviewInputSchema = z.object({
  recommendationId: z.string().uuid(),
  newStatus: z.enum(["completed", "dismissed", "expired"]),
  reasonCode: z
    .enum([
      "completed_action_taken",
      "completed_customer_contacted",
      "dismissed_not_relevant",
      "dismissed_already_handled",
      "dismissed_low_priority",
      "dismissed_other",
      "expired_window_passed",
      "expired_no_action",
    ])
    .nullable()
    .optional(),
  reviewSource: z.enum(["dashboard", "api"]).optional(),
});

export type UpdateRecommendationStatusInput = z.infer<typeof ReviewInputSchema>;

export interface UpdateRecommendationStatusResponse {
  ok: boolean;
  code:
    | "ok"
    | "not_found"
    | "forbidden"
    | "invalid_transition"
    | "invalid_status"
    | "invalid_reason"
    | "stale_status"
    | "db_error";
  recommendationId: string;
  previousStatus?: string;
  newStatus?: string;
  reviewedAt?: string;
}

export const updateSofiaActionRecommendationStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => ReviewInputSchema.parse(data))
  .handler(async ({ data, context }): Promise<UpdateRecommendationStatusResponse> => {
    const { reviewRecommendation } = await import("@/lib/sofia/sofia-action-review.server");
    const result = await reviewRecommendation({
      recommendationId: data.recommendationId,
      newStatus: data.newStatus,
      reasonCode: data.reasonCode ?? null,
      reviewSource: data.reviewSource ?? "dashboard",
      reviewerUserId: context.userId,
      authClient: context.supabase,
      reviewerClaims: context.claims,
    });

    return {
      ok: result.ok,
      code: result.code,
      recommendationId: result.recommendationId,
      previousStatus: result.previousStatus,
      newStatus: result.newStatus,
      reviewedAt: result.reviewedAt,
    };
  });
