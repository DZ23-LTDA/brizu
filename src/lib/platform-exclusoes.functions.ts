/**
 * Plataforma (super_admin): pedidos de exclusão de conta pendentes.
 * Roteiro do atendimento: docs/lojas/exclusao-de-conta-runbook.md.
 *
 * Toda ação é UMA escrita condicional (status = 'pendente') que devolve a
 * linha; sem linha alterada (outra pessoa da equipe agiu antes), não há
 * auditoria e a resposta diz o estado atual.
 *  - Concluir: a função do banco concluir_pedido_de_exclusao confere loja,
 *    assinatura que cobra e concessões, apaga a conta e fecha o pedido numa
 *    transação só.
 *  - Cancelar (a pessoa desistiu): fecha gravando a desistência na mesma escrita.
 * O pedido pendente não bloqueia a conta (carência): não há o que desbloquear.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { assertSuperAdmin } from "@/lib/platform-auth.server";
import { pedidosDeExclusao } from "@/lib/exclusao-de-conta.server";

/** Pedido aberto há mais que isto aparece como atrasado (prazo: 15 dias). */
export const DIAS_PARA_ALERTA = 10;
const DIA_MS = 24 * 60 * 60 * 1000;

export type PedidoDeExclusao = {
  id: string;
  user_id: string;
  email: string | null;
  tipo: string;
  requested_at: string;
  idade_dias: number;
  atrasado: boolean;
};

export type ResultadoAcao = { ok: true; mudou: boolean; status: string };

const porId = z.object({ id: z.string().uuid() });
/**
 * Concluir apaga a conta: a confirmação (o e-mail da conta, ou EXCLUIR se o
 * pedido não tem e-mail) é conferida AQUI, no servidor, contra o pedido.
 */
const conclusao = porId.extend({ confirmacao: z.string().trim().min(1).max(320) });
/** Cancelar exige a referência da desistência por escrito (fica no pedido). */
const cancelamento = porId.extend({ referencia: z.string().trim().min(3).max(300) });

type Contexto = { userId: string; claims: unknown };
type Linha = Record<string, unknown>;

async function lerPedido(
  id: string,
): Promise<{ user_id: string; status: string; email: string | null }> {
  const { data, error } = await pedidosDeExclusao()
    .select("id, user_id, status, email")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Pedido não encontrado.");
  return {
    user_id: String(data.user_id),
    status: String(data.status),
    email: (data.email as string | null) ?? null,
  };
}

/** pendente -> novo status, só se ainda estiver pendente. Devolve a linha ou null. */
async function transicionar(id: string, novo: Linha): Promise<Linha | null> {
  const { data, error } = await pedidosDeExclusao()
    .update(novo)
    .eq("id", id)
    .eq("status", "pendente")
    .select("id, user_id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function auditar(
  ctx: Contexto,
  acao: string,
  alvo: string,
  pedidoId: string,
  motivo: string | null = null,
) {
  try {
    const { logPlatformAudit } = await import("./platform-audit.server");
    await logPlatformAudit({
      action: acao,
      actor_id: ctx.userId,
      actor_email: (ctx.claims as { email?: string } | null)?.email ?? null,
      target_user_id: alvo,
      reason: motivo,
      metadata: { pedido_id: pedidoId },
    });
  } catch (e) {
    // a ação já aconteceu (a desistência fica na linha do pedido): não a
    // transforma em erro para quem operou — só registra
    const { logger } = await import("@/lib/logger");
    logger.error("[platform-exclusoes] auditoria não gravada", {
      acao,
      pedidoId,
      erro: (e as Error).message,
    });
  }
}

export const platformListarPedidosDeExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PedidoDeExclusao[]> => {
    await assertSuperAdmin(context.supabase as never, context.userId);
    const { data, error } = (await pedidosDeExclusao()
      .select("id, user_id, email, tipo, requested_at")
      .eq("status", "pendente")
      .order("requested_at", { ascending: true })
      .limit(500)) as { data: Linha[] | null; error: { message: string } | null };
    if (error) throw new Error(error.message);
    const agora = Date.now();
    return (data ?? []).map((p) => {
      const idade = Math.floor((agora - new Date(String(p.requested_at)).getTime()) / DIA_MS);
      return {
        id: String(p.id),
        user_id: String(p.user_id),
        email: (p.email as string | null) ?? null,
        tipo: String(p.tipo),
        requested_at: String(p.requested_at),
        idade_dias: idade,
        atrasado: idade >= DIAS_PARA_ALERTA,
      };
    });
  });

/** Respostas de concluir_pedido_de_exclusao que impedem apagar a conta. */
const IMPEDIMENTOS: Record<string, string> = {
  loja: "A conta ainda é dona de um estabelecimento: transfira ou encerre a loja antes de concluir.",
  assinatura:
    "Há assinatura Stripe que ainda não está encerrada: cancele-a imediatamente no Stripe e espere a confirmação (canceled).",
  concessao: "A conta concedeu assinaturas como administradora: reatribua as concessões antes.",
  nao_encontrado: "Pedido não encontrado.",
};

export const platformConcluirPedidoDeExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => conclusao.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoAcao> => {
    await assertSuperAdmin(context.supabase as never, context.userId);
    const pedido = await lerPedido(data.id);
    if (pedido.status !== "pendente") return { ok: true, mudou: false, status: pedido.status };
    const esperado = (pedido.email ?? "EXCLUIR").trim().toLowerCase();
    if (data.confirmacao.trim().toLowerCase() !== esperado) {
      throw new Error("A confirmação não confere com o pedido: nada foi apagado.");
    }

    // a função do banco confere as pré-condições (loja, assinatura que cobra,
    // concessões) e apaga a conta NA MESMA TRANSAÇÃO em que fecha o pedido
    const { data: resultado, error } = await (
      supabaseAdmin.rpc as unknown as (
        nome: string,
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message: string } | null }>
    )("concluir_pedido_de_exclusao", {
      _pedido_id: data.id,
      // a auditoria é gravada pela própria função, na mesma transação
      _ator: context.userId,
      _ator_email: (context.claims as { email?: string } | null)?.email ?? null,
    });
    if (error) throw new Error(error.message);
    if (typeof resultado !== "string") throw new Error("Resposta inesperada ao concluir o pedido.");
    if (IMPEDIMENTOS[resultado]) throw new Error(IMPEDIMENTOS[resultado]);
    if (resultado !== "concluida") return { ok: true, mudou: false, status: resultado };
    return { ok: true, mudou: true, status: "concluida" };
  });

export const platformCancelarPedidoDeExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => cancelamento.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoAcao> => {
    await assertSuperAdmin(context.supabase as never, context.userId);
    // a desistência vai NA MESMA escrita que cancela (durável)
    const linha = await transicionar(data.id, {
      status: "cancelada",
      desistencia: data.referencia,
      email: null,
      motivo: null,
    });
    if (!linha) return { ok: true, mudou: false, status: (await lerPedido(data.id)).status };
    await auditar(
      context,
      "account_deletion.canceled",
      String(linha.user_id),
      data.id,
      `desistência: ${data.referencia}`,
    );
    return { ok: true, mudou: true, status: "cancelada" };
  });
