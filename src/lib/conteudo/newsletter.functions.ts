import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { logger } from "@/lib/infra/logger";

/**
 * Inscrição na newsletter do blog. Pública, por isso no servidor: a tabela não aceita
 * escrita de visitante. A resposta é a mesma para e-mail novo ou repetido (não revela
 * quem já se inscreveu), e a linha nasce sem confirmação.
 */
export const inscreverNaNewsletter = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ email: z.string().trim().toLowerCase().max(254).email() }).parse(d),
  )
  .handler(async ({ data }): Promise<{ ok: boolean }> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    // 20 por hora: folga para muita gente no mesmo IP (operadora, evento), pouco para encher a lista
    const ip = getClientIp(getRequest());
    if (!(await checkRateLimit(`newsletter:${ip}`, 20, 3600)).allowed) return { ok: false };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("newsletter_subscribers").upsert(
      { email: data.email, source: "blog", confirmed: false },
      // repetido fica como está: não reabre quem já cancelou
      { onConflict: "email", ignoreDuplicates: true },
    );
    if (error) logger.error("[newsletter] inscrição não gravada", { codigo: error.code });
    return { ok: !error };
  });
