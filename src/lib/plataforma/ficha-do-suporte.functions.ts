/**
 * Ficha do estabelecimento para o suporte (migração 20261124003401).
 *
 *  - Só super_admin com segundo fator. A abertura, com motivo, é gravada ANTES da leitura e vale 30 minutos;
 *    quem trava é o banco: sem abertura válida ele recusa a ficha.
 *  - Quem é responsável pelo estabelecimento vê a data e o motivo de cada abertura, nunca quem abriu.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import {
  CODIGOS_DE_MOTIVO,
  type FichaDoSuporte,
  fichaDoSuporteSchema,
} from "@/lib/plataforma/ficha-do-suporte";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export const ABERTURA_FALHOU =
  "Não foi possível registrar a abertura, então a ficha não foi aberta. Tente de novo.";
export const FICHA_FALHOU = "Não foi possível ler a ficha agora. Tente de novo.";
export const ABERTURAS_FALHARAM =
  "Não foi possível ver quando a ficha foi aberta agora. Tente de novo.";

/** Registra a abertura. Repetir enquanto ela vale devolve o mesmo prazo, sem outro registro. */
export const abrirFicha = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ shopId: z.string().uuid(), motivo: z.enum(CODIGOS_DE_MOTIVO) }).parse(d),
  )
  .handler(async ({ data, context }): Promise<{ valeAte: string }> => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { origemDoPedido } = await import("@/lib/plataforma/origem-do-pedido.server");
    const { ip, navegador } = origemDoPedido();
    const { data: valeAte, error } = await supabaseAdmin.rpc("brizu_suporte_abrir", {
      _shop_id: data.shopId,
      _ator: context.userId,
      _motivo: data.motivo,
      _ip: ip,
      _navegador: navegador,
    });
    if (error?.code === "P0002") throw new Error("Estabelecimento não encontrado.");
    if (error || typeof valeAte !== "string") {
      logger.error("[suporte] abertura não registrada", { codigo: error?.code });
      throw new Error(ABERTURA_FALHOU);
    }
    return { valeAte };
  });

/** A ficha, ou `null` quando não há abertura válida: a tela pede o motivo. */
export const lerFicha = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<FichaDoSuporte | null> => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: ficha, error } = await supabaseAdmin.rpc("brizu_suporte_ficha", {
      _shop_id: data.shopId,
      _ator: context.userId,
    });
    if (error?.message.includes("SUPORTE_SEM_ABERTURA")) return null;
    const lida = fichaDoSuporteSchema.safeParse(ficha);
    if (error || !lida.success) {
      logger.error("[suporte] ficha não lida", { codigo: error?.code ?? "formato" });
      throw new Error(FICHA_FALHOU);
    }
    return lida.data;
  });

/** As 50 aberturas mais recentes nos estabelecimentos de que a pessoa é responsável. */
export const fichasDaMinhaConta = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.rpc("brizu_fichas_da_conta", {
      _quem: context.userId,
    });
    if (error || !data) {
      logger.error("[suporte] aberturas da ficha não lidas", { codigo: error?.code });
      throw new Error(ABERTURAS_FALHARAM);
    }
    return data;
  });
