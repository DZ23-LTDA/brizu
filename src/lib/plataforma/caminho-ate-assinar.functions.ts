/** O caminho da dona até assinar (20261124003775). Só super_admin com o segundo fator; o banco confere o papel de novo. */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { ORIGENS, PASSOS_DO_SITE } from "@/lib/medicao/passos-do-site";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export const PERIODOS = [30, 90, 365] as const;
export type Periodo = (typeof PERIODOS)[number];

const contagem = z.number().int().nonnegative();
const Caminho = z.object({
  site: z.partialRecord(
    z.enum(PASSOS_DO_SITE),
    z.object({ total: contagem, origens: z.partialRecord(z.enum(ORIGENS), contagem) }),
  ),
  empresas: z.object({
    criadas: contagem,
    com_servico: contagem,
    com_agendamento: contagem,
    assinaram: contagem,
  }),
});
export type CaminhoAteAssinar = z.infer<typeof Caminho>;

export const lerCaminhoAteAssinar = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ dias: z.literal(PERIODOS) }))
  .handler(async ({ context, data: { dias } }) => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_plataforma_caminho_ate_assinar", {
      _ator: context.userId,
      _dias: dias,
    });
    if (error) {
      logger.error("caminho-ate-assinar.ler", error);
      throw new Error("caminho_indisponivel");
    }
    return Caminho.parse(data);
  });
