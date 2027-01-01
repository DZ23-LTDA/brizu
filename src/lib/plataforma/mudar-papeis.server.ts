import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";
import { origemDoPedido } from "@/lib/plataforma/origem-do-pedido.server";
import type { Papel } from "@/lib/plataforma/papeis";
import { exigirFatorParaSuperAdmin } from "@/lib/plataforma/platform-auth.server";

/**
 * Muda os papéis de uma conta pela função do banco (20261124003380): uma transação só, com a auditoria
 * dentro dela. Volta sem erro só com a mudança gravada e registrada; o erro já vem no texto da tela.
 * As duas portas (corrigir funções; conceder e retirar) passam por aqui: conferência que valha para toda
 * mudança de papel entra nesta função, antes da chamada ao banco.
 */
export async function mudarPapeis(
  admin: SupabaseClient<Database>,
  pedido: {
    ator: string;
    atorEmail: string | null;
    conta: string;
    modo: "trocar" | "conceder" | "retirar";
    papeis: Papel[];
    motivo?: string | null;
  },
): Promise<{ antes: string[]; depois: string[] }> {
  if (pedido.modo !== "retirar" && pedido.papeis.includes("super_admin")) {
    await exigirFatorParaSuperAdmin(admin, pedido.conta);
  }
  const { ip, navegador } = origemDoPedido();
  const { data, error } = await admin.rpc("brizu_plataforma_mudar_papeis", {
    _ator: pedido.ator,
    _conta: pedido.conta,
    _modo: pedido.modo,
    _papeis: pedido.papeis,
    _ator_email: pedido.atorEmail ?? undefined,
    _motivo: pedido.motivo || undefined,
    _ip: ip ?? undefined,
    _navegador: navegador ?? undefined,
  });
  const feito = data as { ok?: boolean; antes?: string[]; depois?: string[] } | null;
  if (error || feito?.ok !== true) {
    logger.error("[plataforma] papéis não mudaram", { causa: error?.message ?? "sem confirmação" });
    throw new Error(mensagemDosPapeis(error?.message));
  }
  return { antes: feito.antes ?? [], depois: feito.depois ?? [] };
}

const MENSAGENS: Array<[string, string]> = [
  ["papel_invalido", "Uma das funções escolhidas não existe. Nada mudou."],
  ["papeis_vazios", "Escolha ao menos uma função. Nada mudou."],
  ["papeis_sem_mudanca", "Nada mudou: a conta já estava assim."],
  ["conta_inexistente", "Não existe conta com este ID. Nada mudou. Confira o ID e tente de novo."],
  [
    "ultimo_super_admin",
    "Esta é a única conta de Super Admin que consegue entrar. Nada mudou. Dê a função Super Admin a outra conta antes de tirar desta.",
  ],
  ["forbidden", "Sua conta não tem mais a função Super Admin. Nada mudou."],
];

/** Recusa conhecida diz que nada mudou; queda sem resposta não promete isso, porque pode ter gravado. */
function mensagemDosPapeis(causa: string | undefined): string {
  const conhecida = MENSAGENS.find(([codigo]) => causa?.includes(codigo));
  return (
    conhecida?.[1] ??
    "Não foi possível confirmar a mudança das funções. Atualize a lista de usuários e confira antes de tentar de novo."
  );
}
