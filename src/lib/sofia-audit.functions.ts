// Sofia audit log — listing for the audit UI
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

export const listSofiaAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        shopId: z.string().uuid().nullable().optional(),
        limit: z.number().int().min(1).max(200).default(50),
        action: z.string().optional(),
        status: z.string().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("sofia_audit_log")
      .select(
        "id, action, status, persona, params, result, error_message, created_at, shop_id, thread_id",
      )
      .order("created_at", { ascending: false })
      .limit(data.limit);

    if (data.shopId) q = q.eq("shop_id", data.shopId);
    if (data.action) q = q.eq("action", data.action);
    if (data.status) q = q.eq("status", data.status);

    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return (rows ?? []).map((r) => ({
      id: r.id as string,
      action: r.action as string,
      status: r.status as string,
      persona: r.persona as string,
      params_json: JSON.stringify(r.params ?? {}),
      result_json: JSON.stringify(r.result ?? null),
      error_message: (r.error_message ?? null) as string | null,
      created_at: r.created_at as string,
    }));
  });
