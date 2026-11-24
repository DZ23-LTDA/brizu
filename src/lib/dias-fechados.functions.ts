/**
 * Dias da semana em que a loja não abre, para a etapa de data do agendamento
 * público desabilitar esses dias (antes o cliente clicava e via "Sem horários
 * livres").
 *
 * Lê a MESMA fonte da disponibilidade (tabela `business_hours`, src/lib/
 * availability.server.ts), não o JSON `shops.business_hours`, para nunca
 * bloquear um dia que a agenda considera aberto. Na dúvida (sem linhas, erro,
 * loja inexistente), devolve lista vazia: nada é bloqueado e a etapa de
 * horário continua sendo a palavra final.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { logger } from "@/lib/logger";

export type LinhaExpediente = {
  weekday: number;
  closed: boolean;
  opens_at: string | null;
  closes_at: string | null;
};

/**
 * 0 = domingo … 6 = sábado. Mesma regra do motor de disponibilidade
 * (availability.server.ts): um dia SEM linha, marcado `closed` ou sem horário
 * de abertura/fechamento não tem horários, logo aparece como fechado.
 * Exceções (nada é bloqueado; a etapa de horário decide): nenhuma linha
 * cadastrada, ou todos os 7 dias fechados (configuração incompleta).
 */
export function diasFechadosDoExpediente(linhas: readonly LinhaExpediente[]): number[] {
  const validas = linhas.filter((l) => l.weekday >= 0 && l.weekday <= 6);
  if (!validas.length) return [];
  const fechados: number[] = [];
  for (let dia = 0; dia <= 6; dia++) {
    const l = validas.find((x) => x.weekday === dia);
    if (!l || l.closed || !l.opens_at || !l.closes_at) fechados.push(dia);
  }
  return fechados.length >= 7 ? [] : fechados;
}

/**
 * Cache curto por loja (60 s): segura picos na rota pública sem deixar a tela
 * muito tempo desatualizada quando a dona muda o expediente. É só a dica
 * visual; a etapa de horário (availability.server.ts) consulta o banco a cada
 * pedido e continua sendo a palavra final.
 */
const CACHE_MS = 60 * 1000;
const CACHE_MAX = 500;
const cache = new Map<string, { em: number; dias: number[] }>();

/** Só para testes. */
export function _limparCacheDiasFechados(): void {
  cache.clear();
}

export const buscarDiasFechados = createServerFn({ method: "GET" })
  .inputValidator((v: unknown) =>
    z
      .object({
        slug: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[a-z0-9-]+$/),
      })
      .parse(v),
  )
  .handler(async ({ data }): Promise<number[]> => {
    const noCache = cache.get(data.slug);
    if (noCache && Date.now() - noCache.em < CACHE_MS) return noCache.dias;
    try {
      // Fora do cache: limite por IP antes de tocar o banco com service role.
      // Estourou ou o limitador falhou: não consulta e não bloqueia nada.
      const { getRequest } = await import("@tanstack/react-start/server");
      const { checkRateLimit, getClientIp } = await import("@/lib/rate-limit.server");
      // O limite só conta quando o cache por loja não tem a resposta: uma rede
      // inteira atrás do mesmo IP divide o cache. Esgota só quem varre muitas
      // lojas diferentes em pouco tempo (robô).
      const limite = await checkRateLimit(`dias-fechados:${getClientIp(getRequest())}`, 120, 300);
      if (!limite.allowed) {
        logger.warn("[dias-fechados] limite por IP atingido; sem dica de dias fechados", {
          slug: data.slug,
        });
        return [];
      }

      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      // Mesmo filtro da rota de agendamento: o "motor" de todo o Brizu é
      // business_type 'barbearia' (o ramo real fica em shops.ramos). Evita
      // ambiguidade se o mesmo slug existir em outra vertical.
      const { data: loja, error: erroLoja } = await supabaseAdmin
        .from("shops")
        .select("id")
        .eq("slug", data.slug)
        .eq("business_type", "barbearia")
        .maybeSingle();
      if (erroLoja) {
        logger.warn("[dias-fechados] falha ao ler a loja; sem dica de dias fechados", {
          slug: data.slug,
        });
        return [];
      }
      if (!loja) {
        // Slug inexistente ou de outra vertical: normal (link errado), sem alarme.
        logger.info("[dias-fechados] loja não encontrada; sem dica de dias fechados", {
          slug: data.slug,
        });
        return [];
      }
      const { data: linhas, error } = await supabaseAdmin
        .from("business_hours")
        .select("weekday, closed, opens_at, closes_at")
        .eq("shop_id", (loja as { id: string }).id);
      if (error || !linhas) {
        logger.warn("[dias-fechados] falha ao ler o expediente; sem dica de dias fechados", {
          slug: data.slug,
          codigo: error?.code ?? null,
        });
        return [];
      }
      const dias = diasFechadosDoExpediente(linhas as LinhaExpediente[]);
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(data.slug, { em: Date.now(), dias });
      return dias;
    } catch (e) {
      logger.warn("[dias-fechados] erro inesperado; sem dica de dias fechados", {
        slug: data.slug,
        erro: e instanceof Error ? e.name : "desconhecido",
      });
      return [];
    }
  });
