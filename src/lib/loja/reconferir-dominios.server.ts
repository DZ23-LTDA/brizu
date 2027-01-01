/**
 * Relê o TXT dos domínios conferidos (PLANO-BRIZU 1.232): domínio que perdeu o registro para de
 * responder, para um domínio abandonado e comprado por outra pessoa não seguir apontando à loja.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { conferirPosse, type Posse } from "@/lib/loja/posse-do-dominio.server";

const LOTE = 50;

const RESULTADO: Record<Posse, "ok" | "falhou" | "sem_resposta"> = {
  conferida: "ok",
  sem_registro: "falhou",
  valor_errado: "falhou",
  nao_consultado: "sem_resposta",
};

export async function reconferirDominios(): Promise<{ conferidos: number; falhas: number }> {
  const { data, error } = await supabaseAdmin.rpc("brizu_dominios_a_reconferir", {
    _limite: LOTE,
  });
  if (error) {
    logger.error("[dominio] fila de reconferência não lida", { codigo: error.code });
    return { conferidos: 0, falhas: 1 };
  }
  let conferidos = 0;
  let falhas = 0;
  for (const item of data ?? []) {
    const posse = await conferirPosse(item.dominio, item.codigo);
    const gravado = await supabaseAdmin.rpc("brizu_dominio_reconferido", {
      _id: item.id,
      _codigo: item.codigo,
      _resultado: RESULTADO[posse],
    });
    if (gravado.error) {
      falhas += 1;
      logger.error("[dominio] reconferência não gravada", { codigo: gravado.error.code });
    } else conferidos += 1;
  }
  return { conferidos, falhas };
}
