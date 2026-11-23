// FASE 3 — Client Intelligence (LTV, ticket médio, segmentação)
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type ClientSegment = "vip" | "frequente" | "novo" | "em_risco" | "dormente" | "ativo";

export const getClientIntelligence = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string; segment?: ClientSegment; limit?: number }) =>
    z
      .object({
        shopId: z.string().uuid(),
        segment: z.enum(["vip", "frequente", "novo", "em_risco", "dormente", "ativo"]).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("client_intelligence")
      .select(
        "client_id, name, phone, reliability_score, ltv, ticket_medio, visits, last_visit, segment",
      )
      .eq("shop_id", data.shopId)
      .order("ltv", { ascending: false })
      .limit(data.limit ?? 200);
    if (data.segment) q = q.eq("segment", data.segment);

    const { data: rows, error } = await q;
    if (error) throw error;
    return rows ?? [];
  });

export const segmentCounts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("client_intelligence")
      .select("segment, ltv")
      .eq("shop_id", data.shopId);
    if (error) throw error;
    const out: Record<string, { count: number; ltv: number }> = {};
    for (const r of rows ?? []) {
      const seg = (r as { segment: string | null }).segment ?? "outros";
      const ltv = Number((r as { ltv: number | null }).ltv ?? 0);
      out[seg] = out[seg] ?? { count: 0, ltv: 0 };
      out[seg].count++;
      out[seg].ltv += ltv;
    }
    return out;
  });
