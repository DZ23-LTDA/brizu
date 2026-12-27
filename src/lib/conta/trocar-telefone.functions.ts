import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";

let avisouSemEndereco = false;

/**
 * Antes de gastar o SMS da troca de telefone (20261124003513). Passa pelo servidor porque só ele sabe de que endereço de
 * internet vem a pergunta: são 10 por hora por conta e 200 por endereço, contadas no banco. "nao_serve" não diz por quê:
 * número de outra conta e número inválido respondem igual.
 */
export const numeroServeParaTroca = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ fone: z.string().max(20) }).parse(d))
  .handler(async ({ data, context }): Promise<"serve" | "nao_serve" | "muitas_tentativas"> => {
    const { getClientIp } = await import("@/lib/infra/rate-limit.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const endereco = getClientIp(getRequest());
    const semEndereco = !endereco || endereco === "unknown";
    // sem o endereço do proxy, vale só o limite da conta: num limite só, uma pessoa barraria todas as outras
    if (semEndereco && !avisouSemEndereco) {
      avisouSemEndereco = true;
      logger.warn(
        "[troca de telefone] o proxy não informa o endereço de internet: confira TRUSTED_IP_HEADER",
      );
    }
    const { data: resposta, error } = await supabaseAdmin.rpc("brizu_numero_serve_para_troca", {
      _conta: context.userId,
      _fone: data.fone,
      _internet: semEndereco ? "" : endereco,
    });
    if (error) {
      logger.error("[troca de telefone] pergunta do número falhou", { codigo: error.code });
      throw new Error("Não conseguimos conferir o número agora.");
    }
    return resposta === "serve" || resposta === "muitas_tentativas" ? resposta : "nao_serve";
  });
