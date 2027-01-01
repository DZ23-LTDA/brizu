import { ApiError } from "@/lib/conta/auth-api.server";
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import { PLANO_SEM_CONFERIR, planoEmDia } from "@/lib/loja/plano-em-dia.server";

/** O plano aceita coisa nova. Não confere quem pede: chame depois de conferir a loja. */
export async function assertPlanoEmDia(shopId: string): Promise<void> {
  const emDia = await planoEmDia(shopId);
  if (emDia === "sem_conferir") throw new ApiError(503, "PLANO_SEM_CONFERIR", PLANO_SEM_CONFERIR);
  if (!emDia) throw new ApiError(403, "PLANO_VENCIDO", AVISO_CONTA_SO_LEITURA);
}
