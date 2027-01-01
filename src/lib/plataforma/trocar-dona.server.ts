import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { RECUSA_POR_RESGATE } from "@/lib/conta/aviso-de-resgate";
import { logger } from "@/lib/infra/logger";
import { dataCurta } from "@/lib/lgpd/datas";
import { origemDoPedido } from "@/lib/plataforma/origem-do-pedido.server";

/** A conta está em recuperação (20261124003445): a plataforma vê até quando a troca fica bloqueada. */
function bloqueioPorResgate(ate: string | null | undefined): string {
  // o banco manda no formato do Postgres ("2026-12-31 14:00:00+00")
  const quando = dataCurta((ate ?? "").replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  const prazo = quando === "—" ? "" : ` até ${quando}`;
  return `Esta conta está em recuperação. A troca de dona fica bloqueada${prazo}, para proteger a conta.`;
}

/**
 * Troca a dona da loja e grava a auditoria, numa transação só (20261124003515): sem o registro, a troca não
 * acontece. Na mesma transação, o gatilho da 20261124003158 tira da equipe a dona anterior e põe a nova como owner
 * (com a mesma dona, só a recoloca). Só volta sem erro com a troca confirmada.
 */
export async function trocarDonaDaLoja(
  admin: SupabaseClient<Database>,
  pedido: {
    ator: string;
    atorEmail: string | null;
    shopId: string;
    novaDonaId: string;
    caminho: "trocar" | "recuperar";
    motivo?: string;
  },
): Promise<void> {
  const { data: antes, error: erroAntes } = await admin
    .from("shops")
    .select("owner_id")
    .eq("id", pedido.shopId)
    .maybeSingle();
  if (erroAntes) throw new Error(erroAntes.message);
  if (!antes) throw new Error("shop_not_found");

  const { ip, navegador } = origemDoPedido();
  const { data: situacao, error } = await admin.rpc("brizu_plataforma_trocar_dona", {
    _ator: pedido.ator,
    _shop_id: pedido.shopId,
    _nova_dona: pedido.novaDonaId,
    // se outra troca passou na frente, esta não grava: a auditoria nunca registra a dona errada
    _dona_esperada: antes.owner_id,
    _caminho: pedido.caminho,
    _motivo: pedido.motivo,
    _ator_email: pedido.atorEmail ?? undefined,
    _ip: ip ?? undefined,
    _navegador: navegador ?? undefined,
  });
  if (error) {
    logger.error("[plataforma] a dona não foi trocada", { codigo: error.code });
    // sem código, a resposta não chegou: a troca pode ter sido gravada
    if (error.message.includes(RECUSA_POR_RESGATE))
      throw new Error(bloqueioPorResgate(error.details));
    throw new Error(
      error.code
        ? mensagemDeErroParaTela(
            error,
            "Não foi possível trocar o dono. Nada mudou. Tente de novo.",
          )
        : "Não foi possível confirmar a troca. Atualize a lista e confira o dono antes de tentar de novo.",
    );
  }
  if (situacao === "nao_existe") throw new Error("shop_not_found");
  if (situacao !== "trocada") throw new Error("shop_owner_changed");

  // a cobrança de quem saiu já está na fila, gravada na mesma transação. Aqui só se adianta: a troca não espera a
  // Stripe, e a rotina de 10 minutos repete o que falhar
  void import("@/lib/financeiro/billing/encerrar-cobranca-anterior.server")
    .then((m) => m.encerrarCobrancasPendentes(pedido.shopId))
    .catch((e) => logger.error("[cobranca-anterior] não encerrou logo após a troca", e));
}
