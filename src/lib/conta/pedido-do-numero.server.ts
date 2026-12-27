/**
 * Conta só de WhatsApp: aparelho a confirmar não exclui a conta, e o primeiro e-mail espera a confirmação ou, sem nenhum aparelho
 * antigo em uso, 7 dias (migrações 20261124003447 e 20261124003497).
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { sendPushToUser } from "@/lib/infra/push.server";

export type Liberacao =
  | { situacao: "liberado" }
  | { situacao: "espera"; liberaEm: string }
  | { situacao: "a_confirmar" }
  | { situacao: "aparelho_desconhecido" }
  | { situacao: "falha" };

export async function liberarPeloNumero(
  conta: string,
  aparelho: string | undefined,
  acao: "email" | "exclusao",
): Promise<Liberacao> {
  const { data, error } = await supabaseAdmin.rpc("brizu_liberar_pelo_numero", {
    _user_id: conta,
    _segredo: aparelho ?? "",
    _acao: acao,
  });
  if (error?.message === "aparelho_desconhecido") return { situacao: "aparelho_desconhecido" };
  if (error) {
    logger.error("[numero] liberação falhou", { codigo: error.code });
    return { situacao: "falha" };
  }
  if (!data) return { situacao: "liberado" };
  const resposta = data as { a_confirmar: true } | { libera_em: string; novo: boolean };
  if ("a_confirmar" in resposta) return { situacao: "a_confirmar" };
  // o aparelho mais antigo é quem responde: chama por ele uma vez por pedido
  if (resposta.novo) {
    await sendPushToUser(conta, {
      title: "Foi você?",
      body: "Pediram para pôr um e-mail na sua conta do Brizu. Abra para responder.",
      url: "/app",
    }).catch((e: unknown) =>
      logger.error("[numero] aviso no aparelho falhou", { erro: (e as Error).name }),
    );
  }
  return { situacao: "espera", liberaEm: resposta.libera_em };
}
