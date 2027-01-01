/**
 * Equipe pública com os serviços de cada profissional, para a loja que pede o
 * profissional antes do serviço (F27-6). Um pedido só; o resto é filtro.
 */
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import type { Professional, Service } from "@/integrations/supabase/types-helpers";
import { logger } from "@/lib/infra/logger";

export type MembroDaEquipe = Professional & { service_ids: string[] };

const PRAZO_DA_EQUIPE_MS = 4_000;

/**
 * A equipe, ou null quando não dá para começar por ela: falha, demora ou menos
 * de duas pessoas (não há o que escolher). Quem recebe null segue a ordem de
 * sempre, pelo serviço.
 */
export async function carregarEquipe(shopId: string): Promise<MembroDaEquipe[] | null> {
  const abortar = new AbortController();
  const limite = setTimeout(() => abortar.abort(), PRAZO_DA_EQUIPE_MS);
  try {
    const supabase = await carregarSupabase();
    const { data, error } = await supabase
      .rpc("list_public_booking_team" as never, { _shop_id: shopId } as never)
      .abortSignal(abortar.signal);
    if (error) throw error;
    const equipe = (data ?? []) as unknown as MembroDaEquipe[];
    return equipe.length > 1 ? equipe : null;
  } catch (e) {
    logger.warn("[agendar] equipe não carregada; segue pelo serviço", e);
    return null;
  } finally {
    clearTimeout(limite);
  }
}

/** Quem faz o serviço. */
export function quemFaz(equipe: readonly MembroDaEquipe[], servicoId: string): MembroDaEquipe[] {
  return equipe.filter((m) => m.service_ids.includes(servicoId));
}

/** Serviços da pessoa escolhida; sem preferência, os que alguém da equipe faz. */
export function servicosDaEquipe(
  servicos: readonly Service[],
  equipe: readonly MembroDaEquipe[],
  profissionalId: string | null,
): Service[] {
  const quem = profissionalId ? equipe.filter((m) => m.id === profissionalId) : equipe;
  return servicos.filter((s) => quem.some((m) => m.service_ids.includes(s.id)));
}
