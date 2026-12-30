/**
 * O que barra uma ação séria da nota fiscal (mexer na chave do emissor, cancelar uma nota) antes de ela chegar ao banco. O
 * papel de cada pessoa quem confere é o banco, em cada função.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { confirmacaoExtra } from "@/lib/fiscal/confirmacao-extra.server";
import type { Recusa } from "@/lib/fiscal/emissor";
import { enderecoDoMotor } from "@/lib/fiscal/motor-brizu.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";

/** O endereço do motor, só quando já dá para agir: motor ligado e confirmação extra existente. */
export async function motorAberto(): Promise<string | null> {
  return (await confirmacaoExtra()) === "indisponivel" ? null : enderecoDoMotor();
}

/**
 * A sessão é da própria pessoa? Quem sabe é o banco, pela sessão do pedido: com a chave de serviço, as funções da nota não
 * distinguem o suporte. Sem resposta clara, recusa.
 */
export async function sessaoRecusada(supabase: SupabaseClient<Database>): Promise<Recusa | null> {
  const { data, error } = await supabase.rpc("brizu_estado_da_sessao" as never);
  if (error) {
    logger.error("[nota-fiscal] sessão não conferida", { codigo: error.code });
    return "indisponivel";
  }
  if ((data as unknown) === "viva") return null;
  return (data as unknown) === "suporte" ? "suporte" : "entrar_de_novo";
}

/** Sessão própria, confirmação extra e limite. O limite vem por último: recusa por outro motivo não o gasta. */
export async function acaoRecusada(
  context: { userId: string; supabase: SupabaseClient<Database> },
  limite: { nome: string; porHora: number },
): Promise<Recusa | null> {
  const sessao = await sessaoRecusada(context.supabase);
  if (sessao) return sessao;
  const confirmacao = await confirmacaoExtra();
  if (confirmacao !== "confirmada") return confirmacao;
  const dentro = await checkRateLimit(
    `nota:${limite.nome}:${context.userId}`,
    limite.porHora,
    3600,
  );
  return dentro.allowed ? null : "muitas_tentativas";
}
