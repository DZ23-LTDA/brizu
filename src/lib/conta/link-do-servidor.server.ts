/**
 * O único lugar que gera link de entrada pelo servidor (WhatsApp, chave de acesso e suporte). O banco dá à sessão que nasce do link
 * do e-mail um limite de tentativas só dela (20261124003577), e o Auth não diferencia os dois: por isso cada link daqui é registrado
 * antes de ser usado. Sem o registro, não há entrada. O link vale uma vez e não sai do servidor. Com a conta sendo recuperada pelo
 * e-mail, o banco recusaria a sessão: quem chama recebe "recuperando" e diz isso a quem já provou quem é.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";

export async function gerarLinkDoServidor(
  admin: SupabaseClient<Database>,
  email: string,
): Promise<{ token: string; conta: string } | "recuperando" | null> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const token = data?.properties?.hashed_token;
  if (error || !token || !data.user) {
    logger.error("[entrada] o Auth não gerou o link", { codigo: error?.code });
    return null;
  }
  const { data: recuperando, error: semResposta } = await admin.rpc("brizu_sessao_em_recuperacao", {
    _user_id: data.user.id,
  });
  if (semResposta) {
    logger.error("[entrada] não conferi se a conta está em recuperação", {
      codigo: semResposta.code,
    });
    return null;
  }
  if (recuperando) return "recuperando";
  const { data: registrado, error: falha } = await admin.rpc("brizu_registrar_link_do_servidor", {
    _token: token,
  });
  if (falha || !registrado) {
    logger.error("[entrada] o link ficou sem registro e não foi usado", { codigo: falha?.code });
    return null;
  }
  return { token, conta: data.user.id };
}
