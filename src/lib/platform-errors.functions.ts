import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertSuperAdmin } from "@/lib/platform-auth.server";

export const platformListErrorLogs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        scope: z.string().optional(),
        search: z.string().optional(),
        hours: z.number().int().positive().max(720).optional(),
        limit: z.number().int().positive().max(500).optional(),
      })
      .partial()
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const since = new Date(Date.now() - (data.hours ?? 24) * 3600_000).toISOString();
    let q = supabaseAdmin
      .from("error_logs")
      .select("id, scope, message, shop_id, user_id, created_at, context")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 200);

    if (data.scope) q = q.eq("scope", data.scope);
    if (data.search) q = q.ilike("message", `%${data.search}%`);

    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);

    // Agregação por scope (top 10)
    const byScope = new Map<string, number>();
    for (const r of rows ?? []) {
      byScope.set(r.scope, (byScope.get(r.scope) ?? 0) + 1);
    }
    const topScopes = Array.from(byScope.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([scope, count]) => ({ scope, count }));

    return { items: rows ?? [], topScopes, total: rows?.length ?? 0 };
  });
