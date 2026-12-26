/**
 * E-mail a quem deixou de ser a dona, quando a assinatura dela termina. Leva só o nome que o estabelecimento tinha na
 * hora da troca: nada do que veio depois. O aviso é cortesia, e falhar aqui não reabre a cobrança.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { origemDoSite } from "@/lib/config/publico";
import { sendEmail } from "@/lib/email/send.server";
import { renderTemplate } from "@/lib/email/templates";
import { logger } from "@/lib/infra/logger";

/** Endereço interno de quem entrou só pelo telefone: não recebe e-mail. */
const SEM_CAIXA = "@dz23.local";

export async function avisarQuemSaiu(anterior: string, nomeDaLoja: string | null): Promise<void> {
  try {
    const { data } = await supabaseAdmin.auth.admin.getUserById(anterior);
    const email = data?.user?.email;
    if (!email || email.endsWith(SEM_CAIXA)) return;
    const { html, text } = renderTemplate("billing-notice", {
      message: `${nomeDaLoja || "Um estabelecimento seu"} passou para outra pessoa no Brizu. A assinatura que você pagava não será renovada e não haverá novas cobranças. As faturas já pagas continuam em Perfil, na sua conta: ${origemDoSite()}/app/perfil`,
    });
    const envio = await sendEmail({
      to: email,
      subject: "Sua assinatura do Brizu não será renovada",
      html,
      text,
      tags: [{ name: "tipo", value: "cobranca_encerrada" }],
    });
    if (!envio.ok) logger.warn("[cobranca-anterior] aviso por e-mail não saiu", { anterior });
  } catch {
    logger.warn("[cobranca-anterior] aviso por e-mail não saiu", { anterior });
  }
}
