/** Indicações entre estabelecimentos (20261124003760). Só super_admin com o segundo fator; o banco confere o papel de novo. */
import { createServerFn } from "@tanstack/react-start";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export const listarIndicacoes = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_plataforma_indicacoes", {
      _ator: context.userId,
    });
    if (error) {
      logger.error("indicacoes.listar", error);
      throw new Error("indicacoes_indisponiveis");
    }
    return data;
  });
