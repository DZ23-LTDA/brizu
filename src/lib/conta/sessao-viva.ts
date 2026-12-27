/**
 * A sessão do token ainda existe? (R18, migração 20261124002830)
 *
 * getClaims só confere a assinatura: o access token de uma sessão apagada (sair,
 * desarme do pré-sequestro) seguiria valendo até expirar. Quem atende pedido
 * autenticado no servidor chama isto, porque muita função grava com service role,
 * onde nem a RLS nem o gancho do PostgREST chegam. Vale também se o gancho não
 * pôde ser ligado: a RPC confere a sessão ela mesma.
 */
import { logger } from "@/lib/infra/logger";

type EstadoDaSessao = "viva" | "encerrada" | "falta_fator" | "indisponivel";

type Resposta = {
  data: unknown;
  error: { code?: string; message?: string } | null;
  status?: number;
};

export async function estadoDaSessao(
  supabase: {
    rpc: (fn: "brizu_sessao_viva" | "brizu_segundo_fator_pendente") => PromiseLike<Resposta>;
  },
  claims: { session_id?: unknown },
): Promise<EstadoDaSessao> {
  // todo token do Auth traz session_id; sem ele não há sessão para conferir
  if (!claims.session_id) return "viva";
  const { data, error, status } = await supabase.rpc("brizu_sessao_viva");
  // 401: o gancho (ou o PostgREST) já recusou o token
  if (error && (status === 401 || error.code === "PT401")) {
    return error.message === "falta_segundo_fator" ? "falta_fator" : "encerrada";
  }
  if (!error && data === true) return "viva";
  if (!error && data === false) {
    // sem o gancho ligado: a recusa não traz o motivo (20261124003414)
    const { data: falta } = await supabase.rpc("brizu_segundo_fator_pendente");
    return falta === true ? "falta_fator" : "encerrada";
  }
  // sem isto, uma falha de permissão ou de cache do PostgREST pareceria queda do Auth
  logger.error("[sessao] conferência indisponível", { codigo: error?.code, status });
  return "indisponivel";
}
