// Sofia Relationship Engine — Recommendation Listing (PR-040).
//
// Super-admin gated server function that lists advisory recommendations for
// the platform-wide review queue. Returns ONLY non-PII fields. No phone,
// name, email, message, prompt, secret, token, or free-text customer data.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const FiltersSchema = z.object({
  status: z.enum(["recommended", "completed", "dismissed", "expired"]).nullable().optional(),
  priority: z.enum(["low", "medium", "high", "critical"]).nullable().optional(),
  actionType: z.string().max(64).nullable().optional(),
  requiresHuman: z.boolean().nullable().optional(),
  createdFrom: z.string().datetime().nullable().optional(),
  createdTo: z.string().datetime().nullable().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export type ListRecommendationsInput = z.infer<typeof FiltersSchema>;

export interface RecommendationRow {
  id: string;
  action_type: string | null;
  priority: string | null;
  confidence: number | null;
  relationship_score: number | null;
  churn_risk: string | null;
  urgency: string | null;
  suggested_timing: string | null;
  requires_human: boolean | null;
  status: string;
  created_at: string;
  expires_at: string | null;
}

export interface ListRecommendationsResult {
  ok: boolean;
  rows: RecommendationRow[];
}

export const listSofiaActionRecommendations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => FiltersSchema.parse(data ?? {}))
  .handler(async ({ data, context }): Promise<ListRecommendationsResult> => {
    // Authorize: super_admin only for platform-wide visibility.
    const { data: isAdmin } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "super_admin",
    });
    if (!isAdmin) return { ok: false, rows: [] };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let q = supabaseAdmin
      .from("sofia_action_recommendations")
      .select(
        "id, action_type, priority, confidence, relationship_score, churn_risk, urgency, suggested_timing, requires_human, status, created_at, expires_at",
      )
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 100);

    if (data.status) q = q.eq("status", data.status);
    if (data.priority) q = q.eq("priority", data.priority);
    if (data.actionType) q = q.eq("action_type", data.actionType);
    if (typeof data.requiresHuman === "boolean") q = q.eq("requires_human", data.requiresHuman);
    if (data.createdFrom) q = q.gte("created_at", data.createdFrom);
    if (data.createdTo) q = q.lte("created_at", data.createdTo);

    const { data: rows, error } = await q;
    if (error) return { ok: false, rows: [] };

    return { ok: true, rows: (rows ?? []) as RecommendationRow[] };
  });
