import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { logger } from "@/lib/infra/logger";
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";

export const PLANO_SEM_CONFERIR =
  "Nada foi alterado: não deu para conferir o plano agora. Tente de novo em instantes.";

/**
 * A mesma regra da trava do banco (acesso FULL, TRIAL ou GRACE), para o que o servidor começa com a chave de
 * serviço, que passa por cima dela. Não confere quem pede: chame depois da conferência de papel e de loja.
 * dz23_can_write não serve aqui: para a chave de serviço ela responde sempre "sim".
 */
export async function planoEmDia(shopId: string): Promise<boolean | "sem_conferir"> {
  const { data, error } = await supabaseAdmin.rpc("dz23_plan_state", { _shop_id: shopId });
  const acesso = data?.[0]?.access;
  if (error || !acesso) {
    logger.error("[plano] conferência falhou; nada é gravado", { shopId, codigo: error?.code });
    return "sem_conferir";
  }
  return ["FULL", "TRIAL", "GRACE"].includes(acesso);
}

export async function exigirPlanoEmDia(shopId: string): Promise<void> {
  const emDia = await planoEmDia(shopId);
  if (emDia === "sem_conferir") throw new ErroComMensagemPronta(PLANO_SEM_CONFERIR);
  if (!emDia) throw new ErroComMensagemPronta(AVISO_CONTA_SO_LEITURA);
}
