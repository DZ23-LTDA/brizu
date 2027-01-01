/**
 * O único ponto em que a nota fiscal pede a confirmação extra (chave de acesso ou segundo fator, nos últimos 15 minutos)
 * antes de gravar, testar, trocar ou remover a chave do emissor e antes de cancelar uma nota.
 *
 * Quem confere é o banco (public.brizu_confirmacao_recente, 20261124003415), pela sessão do pedido: a chave de serviço não diz
 * quem entrou nem quando. A sessão do suporte nunca passa (20261124003453). Só o "sim" do banco vale; sem resposta, recusa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";

type ConfirmacaoExtra = "confirmada" | "entrar_de_novo" | "indisponivel";

export async function confirmacaoExtra(
  supabase: SupabaseClient<Database>,
): Promise<ConfirmacaoExtra> {
  const { data, error } = await supabase.rpc("brizu_confirmacao_recente");
  if (error) {
    logger.error("[nota-fiscal] confirmação extra não conferida", { codigo: error.code });
    return "indisponivel";
  }
  return data === true ? "confirmada" : "entrar_de_novo";
}
