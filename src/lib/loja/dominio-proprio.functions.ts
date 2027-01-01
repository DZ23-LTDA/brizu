import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Conferencia } from "@/lib/loja/dominio-proprio.server";

const pedido = z.object({ shopId: z.string().uuid(), id: z.string().uuid() });

export const conferirDominioDaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => pedido.parse(d))
  .handler(async ({ data, context }): Promise<Conferencia> => {
    const { conferirDominio } = await import("@/lib/loja/dominio-proprio.server");
    return conferirDominio(context.supabase, context.userId, data.shopId, data.id);
  });
