/**
 * Leitura PÚBLICA da política de cancelamento de uma loja, para o cliente ver
 * antes de agendar (passo de dados do /agendar e página da loja).
 *
 * A tabela só é legível por membro da loja, então a leitura passa pelo servidor
 * (service role), com limite por IP, e devolve só quatro números. Sem política,
 * política desligada ou loja que não existe: `politica: null` CONFIRMADO (a tela
 * não mostra nada). Erro de leitura ou limite: lança, e a tela diz que não deu
 * para ver; nunca inventa uma política.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { PoliticaPublica } from "@/lib/loja/politica-publica";

export type RespostaDaPolitica = { politica: PoliticaPublica | null };

export const lerPoliticaPublica = createServerFn({ method: "GET" })
  .validator((value: unknown) =>
    z
      .object({
        slug: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[a-z0-9-]+$/),
      })
      .parse(value),
  )
  .handler(async ({ data }): Promise<RespostaDaPolitica> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(`politica-publica:${getClientIp(getRequest())}`, 120, 300);
    if (!limite.allowed) throw new Error("rate_limit_exceeded");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { MOTOR_DE_AGENDA } = await import("@/lib/marketplace/verticals");
    const { data: loja, error: erroLoja } = await supabaseAdmin
      .from("shops")
      .select("id")
      .eq("slug", data.slug)
      .eq("business_type", MOTOR_DE_AGENDA)
      .maybeSingle();
    if (erroLoja) throw new Error("politica_publica_loja_falhou");
    if (!loja) return { politica: null };

    const { data: linha, error } = await supabaseAdmin
      .from("barber_cancellation_policies")
      .select("free_window_hours, partial_window_hours, partial_percent, no_show_percent, enabled")
      .eq("shop_id", (loja as { id: string }).id)
      .maybeSingle();
    if (error) throw new Error("politica_publica_leitura_falhou");
    if (!linha || linha.enabled !== true) return { politica: null };
    return {
      politica: {
        janelaGratuitaHoras: Number(linha.free_window_hours ?? 0),
        janelaParcialHoras: Number(linha.partial_window_hours ?? 0),
        percentualParcial: Number(linha.partial_percent ?? 0),
        percentualFalta: Number(linha.no_show_percent ?? 0),
      },
    };
  });
