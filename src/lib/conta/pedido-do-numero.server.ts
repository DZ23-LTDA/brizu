/**
 * Conta só de WhatsApp: aparelho a confirmar não exclui a conta nem põe o primeiro e-mail (migrações 20261124003447, 20261124003538 e
 * 20261124003570).
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

export type Liberacao =
  | { situacao: "liberado" }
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
  return { situacao: data ? "a_confirmar" : "liberado" };
}
