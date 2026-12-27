/** Plataforma (super_admin): todas as contestações de pagamento, com o prazo e o repasse (20261124003396). */
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export type ContestacaoDaPlataforma =
  Database["public"]["Functions"]["brizu_plataforma_contestacoes"]["Returns"][number];

/** As que pedem uma pessoa e as abertas vêm primeiro: o que ficar de fora são as encerradas mais antigas. */
const LIMITE = 200;

export const platformListarContestacoes = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ContestacaoDaPlataforma[]> => {
    await assertSuperAdmin(context);
    const { data, error } = await supabaseAdmin.rpc("brizu_plataforma_contestacoes", {
      _limite: LIMITE,
    });
    if (error || !data) throw new Error("Não foi possível carregar as contestações.");
    return data;
  });
