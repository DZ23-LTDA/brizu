import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** O telefone do estabelecimento para o "Avisar atraso" de quem entrou na conta, um por vez. */
export const buscarTelefoneDaVitrine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ shopId: z.string().uuid() }).strict().parse(data))
  .handler(async ({ data }): Promise<string | null> => {
    const { telefoneDaVitrine } = await import("@/lib/loja/telefone-da-vitrine.server");
    return telefoneDaVitrine(data.shopId);
  });
