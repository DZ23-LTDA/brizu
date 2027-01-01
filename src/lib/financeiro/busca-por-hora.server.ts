import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

/**
 * Cobre o webhook perdido: percorre, uma vez por hora, o que a Stripe criou nos últimos dias. A varredura roda a cada
 * minuto, e a trava fica presa de propósito: é ela que espaça a busca. Só a busca que não terminou a solta.
 */
const UMA_HORA_S = 60 * 60;
/** Cobre o prazo de resposta ao banco numa contestação e o webhook parado por semanas. */
const DIAS_DA_BUSCA = 30;

/** Devolve quantas falhas houve na busca em si; as de cada item são de quem trata o item. */
export async function buscarUmaVezPorHora<T>(b: {
  trava: string;
  agora: number;
  listar: (criadosDesde: number) => AsyncIterable<T>;
  manter: () => Promise<boolean>;
  tratar: (item: T) => Promise<void>;
}): Promise<number> {
  const { data: dono, error } = await supabaseAdmin.rpc("brizu_tentar_trava", {
    p_nome: b.trava,
    p_segundos: UMA_HORA_S,
  });
  if (error) return 1;
  if (!dono) return 0;
  let completa = true;
  let falhas = 0;
  try {
    for await (const item of b.listar(Math.floor(b.agora / 1000) - DIAS_DA_BUSCA * 86_400)) {
      if (!(await b.manter())) {
        completa = false;
        break;
      }
      await b.tratar(item);
    }
  } catch (e) {
    completa = false;
    falhas = 1;
    logger.error("[cobranca-varredura] busca na Stripe falhou", undefined, {
      busca: b.trava,
      erro: (e as Error).message,
    });
  } finally {
    if (!completa) {
      await supabaseAdmin.rpc("brizu_soltar_trava", { p_nome: b.trava, p_dono: dono });
    }
  }
  return falhas;
}
