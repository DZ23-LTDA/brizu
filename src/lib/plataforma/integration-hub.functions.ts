// Phase 12 — Integration Hub: provider-agnostic config layer
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import type { ProviderRow } from "./integration-hub-catalog";

export const listProviders = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shop_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<ProviderRow[]> => {
    // só o que os cartões mostram: a resposta vai ao navegador, e a linha guarda credencial cifrada
    // (credentials_enc) e segredo de linha antiga (secret_refs e config)
    const { data: rows, error } = await context.supabase
      .from("integration_providers")
      .select("kind, provider, enabled, last_status, last_checked_at, last_error")
      .eq("shop_id", data.shop_id)
      .order("kind");
    if (error) throw new Error(error.message);
    return rows ?? [];
  });
