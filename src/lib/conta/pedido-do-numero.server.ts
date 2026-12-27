/** Conta só de WhatsApp (migração 20261124003447): pôr o primeiro e-mail ou excluir pode esperar 7 dias. */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { sendPushToUser } from "@/lib/infra/push.server";

export type Liberacao =
  | { situacao: "liberado" }
  | { situacao: "espera"; liberaEm: string }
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
  const { libera_em, novo } = data as { libera_em: string; novo: boolean };
  // o aparelho mais antigo é quem responde: chama por ele uma vez por pedido
  if (novo) {
    await sendPushToUser(conta, {
      title: "Foi você?",
      body: `Pediram para ${acao === "email" ? "pôr um e-mail na" : "excluir a"} sua conta do Brizu. Abra para responder.`,
      url: "/app",
    }).catch((e: unknown) =>
      logger.error("[numero] aviso no aparelho falhou", { erro: (e as Error).name }),
    );
  }
  return { situacao: "espera", liberaEm: libera_em };
}
