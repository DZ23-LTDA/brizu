/**
 * Registro do consumo de IA (public.ai_usage_logs) pelo SERVIDOR.
 *
 * A tabela não tem política de INSERT para o navegador (e a 20261124003159 fecha o resto): gravar com o cliente da
 * SESSÃO da pessoa era negado em silêncio e o consumo ficava sem registro. Aqui a gravação é do servidor
 * (supabaseAdmin), com a loja e a pessoa que o CHAMADOR já conferiu pela sessão (nunca do corpo do pedido).
 *
 * Falha ao registrar nunca derruba a resposta: vai ao logger. A cota mensal NÃO sai desta tabela (vem do checkRateLimit).
 */
import { logger } from "@/lib/infra/logger";

export type UsoDeIa = {
  shopId: string;
  userId: string;
  /** de onde veio o uso (ex.: "sofia_chat") */
  feature: string;
  provider?: string | null;
  model?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  latencyMs?: number | null;
  /** a CHECK da tabela só aceita "ok" ou "error" */
  status: "ok" | "error";
  errorMessage?: string | null;
};

export async function registrarUsoDeIa(uso: UsoDeIa): Promise<void> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("ai_usage_logs").insert({
      shop_id: uso.shopId,
      user_id: uso.userId,
      feature: uso.feature,
      provider: uso.provider ?? null,
      model: uso.model ?? null,
      prompt_tokens: uso.promptTokens ?? null,
      completion_tokens: uso.completionTokens ?? null,
      total_tokens: uso.totalTokens ?? null,
      latency_ms: uso.latencyMs != null ? Math.max(0, Math.round(uso.latencyMs)) : 0,
      status: uso.status,
      error_message: uso.errorMessage ?? null,
    });
    if (error) logger.error("[ai_usage_logs] não foi possível registrar o uso de IA", error);
  } catch (e) {
    logger.error("[ai_usage_logs] exceção ao registrar o uso de IA", e);
  }
}
