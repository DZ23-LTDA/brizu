import { z } from "zod";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import {
  configured,
  dentroDoLimite,
  lerTelemetria,
} from "@/lib/infra/marketplace-analytics.server";
import { medicaoDoSiteLigada, ORIGENS, PASSOS_DO_SITE } from "@/lib/medicao/passos-do-site";

const Passagem = z.object({
  passo: z.enum(PASSOS_DO_SITE),
  // o que a pessoa escreveu no endereço nunca passa daqui
  origem: z.enum(ORIGENS).optional().catch(undefined),
});

/** Soma uma passagem. Quem chama recebe sempre a mesma resposta: recusa, limite e falha não aparecem. */
export async function registrarPassoDoSite(request: Request): Promise<void> {
  if (!medicaoDoSiteLigada() || !configured()) return;
  try {
    const lido = await lerTelemetria(request, Passagem);
    if (!lido || !(await dentroDoLimite(request, "passo-do-site"))) return;
    const { error } = await supabaseAdmin.rpc("brizu_contar_passo_do_site", {
      _passo: lido.passo,
      _origem: lido.origem ?? "sem_origem",
    });
    // sem isto a contagem encolheria calada
    if (error) logger.warn("passo do site não contado", { passo: lido.passo, codigo: error.code });
  } catch {
    // corpo ilegível ou banco fora: a visita segue igual
  }
}
