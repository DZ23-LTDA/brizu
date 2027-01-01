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

/** "suporte": a equipe do Brizu está na conta de outra pessoa (item 1.165). Quem não trata isso recusa. */
type EstadoDaSessao = "viva" | "suporte" | "encerrada" | "falta_fator" | "indisponivel";

/** Código que a tela traduz: a sessão de suporte não passa por esta porta. */
export const SUPORTE_NAO_PODE = "suporte_nao_pode";

type Resposta = {
  data: unknown;
  error: { code?: string; message?: string } | null;
  status?: number;
};

export async function estadoDaSessao(
  supabase: { rpc: (fn: "brizu_estado_da_sessao") => PromiseLike<Resposta> },
  claims: { session_id?: unknown },
): Promise<EstadoDaSessao> {
  // todo token do Auth traz session_id; sem ele não há sessão para conferir
  if (!claims.session_id) return "viva";
  const { data, error, status } = await supabase.rpc("brizu_estado_da_sessao");
  // 401: o gancho (ou o PostgREST) já recusou o token
  if (error && (status === 401 || error.code === "PT401")) {
    return error.message === "falta_segundo_fator" ? "falta_fator" : "encerrada";
  }
  // sem o gancho ligado, o banco diz o mesmo na resposta
  if (
    !error &&
    (data === "viva" || data === "suporte" || data === "encerrada" || data === "falta_fator")
  )
    return data;
  // sem isto, uma falha de permissão ou de cache do PostgREST pareceria queda do Auth
  logger.error("[sessao] conferência indisponível", { codigo: error?.code, status });
  return "indisponivel";
}
