/**
 * Apagar um e-mail da newsletter a pedido da pessoa (LGPD art. 18, migração
 * supabase/migrations/20261124003382_brizu_descarte_do_que_venceu.sql).
 *
 *  - Só super_admin com segundo fator; o servidor confere e o banco confere de novo.
 *    Quando a R64-A trouxer exigirFatorParaSuperAdmin, a troca é só em exigirDona().
 *  - Primeiro conta, depois apaga: a tela mostra quantas linhas saem antes de confirmar.
 *  - Não há prazo automático: é decisão da dona, ainda aberta.
 *  - Log só com o código do erro, nunca com o e-mail.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export const NEWSLETTER_SEM_PERMISSAO = "Só a dona da plataforma pode apagar da newsletter.";
export const NEWSLETTER_FALHOU =
  "Não conseguimos confirmar agora. Procure o e-mail de novo para ver se ele ainda está na lista.";

const pedido = z.object({ email: z.string().trim().toLowerCase().max(254).email() });

async function exigirDona(context: Parameters<typeof assertSuperAdmin>[0]): Promise<void> {
  try {
    await assertSuperAdmin(context);
  } catch (e) {
    const mensagem = e instanceof Error ? e.message : "";
    if (mensagem === "mfa_required") throw e;
    if (mensagem.startsWith("Forbidden")) throw new Error(NEWSLETTER_SEM_PERMISSAO);
    logger.error("[lgpd-newsletter] conferir a dona falhou", {
      tipo: e instanceof Error ? e.name : typeof e,
    });
    throw new Error(NEWSLETTER_FALHOU);
  }
}

async function linhas(ator: string, email: string, soContar: boolean): Promise<number> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("lgpd_apagar_da_newsletter", {
    _ator_id: ator,
    _email: email,
    _so_contar: soContar,
  });
  if (error) {
    logger.error("[lgpd-newsletter] a função do banco falhou", { codigo: error.code });
    throw new Error(error.code === "42501" ? NEWSLETTER_SEM_PERMISSAO : NEWSLETTER_FALHOU);
  }
  if (typeof data !== "number") throw new Error(NEWSLETTER_FALHOU);
  return data;
}

/** Quantas inscrições este e-mail tem. Não apaga nada. */
export const contarNaNewsletter = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => pedido.parse(d))
  .handler(async ({ data, context }): Promise<{ linhas: number }> => {
    await exigirDona(context);
    return { linhas: await linhas(context.userId, data.email, true) };
  });

/** Apaga de vez as inscrições deste e-mail e devolve quantas saíram (zero: não estava lá). */
export const apagarDaNewsletter = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => pedido.parse(d))
  .handler(async ({ data, context }): Promise<{ linhas: number }> => {
    await exigirDona(context);
    return { linhas: await linhas(context.userId, data.email, false) };
  });
