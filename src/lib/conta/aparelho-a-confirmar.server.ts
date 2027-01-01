/**
 * Conta só de WhatsApp num aparelho que ela não conhece (migração 20261124003479): quem está nele pode ter herdado o número.
 * As funções que usam a chave do servidor não passam pelas políticas do banco, e perguntam aqui.
 */
import { COMO_CONFIRMAR } from "@/lib/conta/pedido-do-numero";
import { logger } from "@/lib/infra/logger";

type ClienteDaPessoa = {
  rpc: (
    nome: "brizu_sessao_ve_desde",
  ) => PromiseLike<{ data: string | null; error: { code?: string } | null }>;
};

export const CONFIRME_O_APARELHO = `Este aparelho ainda não foi confirmado. ${COMO_CONFIRMAR}`;

/** Desde quando a sessão enxerga a conta: null = tudo; "infinity" = nada de antes. Sem resposta do banco, lança. */
export async function sessaoVeDesde(doUsuario: ClienteDaPessoa): Promise<string | null> {
  const { data, error } = await doUsuario.rpc("brizu_sessao_ve_desde");
  if (error || !data) {
    logger.error("[aparelho] o banco não disse o que a sessão vê", { codigo: error?.code });
    throw new Error("Não conseguimos conferir o seu aparelho agora. Tente de novo em instantes.");
  }
  return data === "-infinity" ? null : data;
}

/** Para o que muda a conta inteira: recusa em aparelho a confirmar. */
export async function exigirAparelhoProvado(doUsuario: ClienteDaPessoa): Promise<void> {
  if ((await sessaoVeDesde(doUsuario)) !== null) throw new Error(CONFIRME_O_APARELHO);
}
