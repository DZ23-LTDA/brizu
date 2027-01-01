import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { loginRecente } from "@/lib/conta/login-recente";
import { reaisParaCentavos } from "@/lib/financeiro/dinheiro";
import { logger } from "@/lib/infra/logger";
import {
  ESCOLHAS,
  type MensalidadesDaLoja,
  type RespostaDaDevolucao,
} from "@/lib/plataforma/devolucao-do-plano";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export const CONSULTA_SEM_REGISTRO =
  "Não foi possível registrar a consulta, então as mensalidades não foram lidas. Tente de novo.";

/**
 * As mensalidades pagas de um estabelecimento, o que já voltou de cada uma e as devoluções pedidas aqui.
 * A consulta entra na auditoria ANTES da leitura (20261124003596): sem registro, não há leitura.
 */
export const mensalidadesDaLoja = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<MensalidadesDaLoja> => {
    await assertSuperAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { origemDoPedido } = await import("@/lib/plataforma/origem-do-pedido.server");
    const { ip, navegador } = origemDoPedido();
    const { error } = await supabaseAdmin.rpc("brizu_suporte_consultou_cobranca", {
      _shop_id: data.shopId,
      _ator: context.userId,
      _ip: ip,
      _navegador: navegador,
    });
    if (error) {
      logger.error("[suporte] consulta às mensalidades não registrada", { codigo: error.code });
      throw new Error(CONSULTA_SEM_REGISTRO);
    }
    const { lerMensalidades } = await import("@/lib/financeiro/billing/devolucao-do-plano.server");
    return lerMensalidades(data.shopId);
  });

/** Devolve com o dinheiro da plataforma. Entrada recente, segundo fator, motivo e o valor escrito de novo. */
export const devolverMensalidadeDaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        pedido: z.string().uuid(),
        shopId: z.string().uuid(),
        fatura: z.string().regex(/^in_[A-Za-z0-9_]+$/),
        valorCentavos: z.number().int().positive(),
        jaDevolvidoCentavos: z.number().int().min(0),
        valorDigitado: z.string().max(30),
        motivo: z.string().trim().min(3).max(500),
        escolha: z.enum(ESCOLHAS),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDaDevolucao> => {
    await assertSuperAdmin(context);
    if (!loginRecente((context.claims ?? {}) as Record<string, unknown>)) {
      return { resultado: "reautenticar" };
    }
    const { valorDigitado, ...pedido } = data;
    if (reaisParaCentavos(valorDigitado) !== pedido.valorCentavos) {
      return {
        resultado: "recusada",
        mensagem: "O valor escrito na confirmação não é o da devolução. Nada foi devolvido.",
      };
    }
    const { devolverMensalidade } =
      await import("@/lib/financeiro/billing/devolucao-do-plano.server");
    return devolverMensalidade({ ...pedido, por: context.userId });
  });
