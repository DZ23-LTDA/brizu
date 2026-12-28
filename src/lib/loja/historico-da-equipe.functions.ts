/**
 * Histórico da equipe (tela Acessos). Só a dona e as sócias: quem decide é o banco, em nome de quem está logado. A
 * administração recebe `null`, e a tela não mostra o cartão.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import {
  cursorDoHistorico,
  paginaDoHistorico,
  type PaginaDoHistorico,
} from "@/lib/loja/historico-da-equipe";

export const historicoDaEquipe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ shopId: z.string().uuid(), cursor: cursorDoHistorico.nullable() }).parse(d),
  )
  .handler(async ({ data, context }): Promise<PaginaDoHistorico | null> => {
    const { data: resposta, error } = await supabaseAdmin.rpc("brizu_historico_da_equipe", {
      _ator: context.userId,
      _shop_id: data.shopId,
      ...(data.cursor && {
        _antes_de: data.cursor.antes_de,
        _antes_do_id: data.cursor.antes_do_id,
      }),
    });
    if (error?.code === "42501" && error.message === "sem_permissao_na_loja") return null;
    const pagina = error ? null : paginaDoHistorico.safeParse(resposta);
    if (!pagina?.success) {
      logger.error("[acessos] histórico da equipe falhou", { codigo: error?.code ?? "formato" });
      throw new Error("Não foi possível carregar o histórico da equipe.");
    }
    return pagina.data;
  });
