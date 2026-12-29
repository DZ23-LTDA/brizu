/**
 * Plataforma (super_admin): pedidos de exclusão de conta pendentes.
 * Roteiro do atendimento: docs/lojas/exclusao-de-conta-runbook.md.
 *
 * Toda ação é UMA escrita condicional (status = 'pendente') que devolve a
 * linha; sem linha alterada (outra pessoa da equipe agiu antes), não há
 * auditoria e a resposta diz o estado atual.
 *  - Concluir: a função do banco concluir_pedido_de_exclusao confere loja,
 *    assinatura que cobra, concessões e horários futuros, tira os dados do
 *    profissional, apaga a conta e fecha o pedido numa transação só.
 *  - Cancelar (a pessoa desistiu): fecha gravando a desistência na mesma escrita.
 * O pedido pendente não bloqueia a conta (carência): não há o que desbloquear.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";
import type { OQueSegura, PagamentoPreso } from "@/lib/plataforma/o-que-segura-a-saida";
import { adiantarAvisosDeExclusao } from "@/lib/plataforma/avisos-de-exclusao.server";
import { pedidosDeExclusao } from "@/lib/plataforma/exclusao-de-conta.server";
import {
  cancelarLimpezaDeFotos,
  limparFotosPendentes,
  liberarFotos,
  prorrogarFotos,
  registrarLimpezaDeFotos,
  reservarFotos,
} from "@/lib/conta/foto-de-perfil.server";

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
  segura: OQueSegura;
};

export type ResultadoAcao = { ok: true; mudou: boolean; status: string };

const porId = z.object({ id: z.string().uuid() });
/**
 * Concluir apaga a conta: a confirmação (o e-mail da conta, ou EXCLUIR se o
 * pedido não tem e-mail) é conferida AQUI, no servidor, contra o pedido.
 */
const conclusao = porId.extend({
  confirmacao: z.string().trim().min(1).max(320),
  /** vencido o prazo: cancelar os horários futuros na mesma ação */
  cancelarHorarios: z.boolean().default(false),
});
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
    const { logger } = await import("@/lib/infra/logger");
    logger.error("[platform-exclusoes] auditoria não gravada", {
      acao,
      pedidoId,
      erro: (e as Error).message,
    });
  }
}

/** Prazo, horários futuros e pagamentos presos de cada pedido (20261124003521). */
async function lerOQueSegura(ids: string[]): Promise<Record<string, OQueSegura>> {
  if (ids.length === 0) return {};
  const { data, error } = await supabaseAdmin.rpc("brizu_o_que_segura_a_saida", { _pedidos: ids });
  if (error) throw new Error(error.message);
  const agora = Date.now();
  return Object.fromEntries(
    Object.entries(data as Record<string, Linha>).map(([id, s]) => [
      id,
      {
        prazo: String(s.prazo),
        vencido: new Date(String(s.prazo)).getTime() <= agora,
        horarios: Number(s.horarios),
        aDevolverCents: Number(s.a_devolver_cents),
        presos: (s.presos as Linha[]).map((p) => ({
          pagamentoId: String(p.pagamento_id),
          loja: String(p.loja),
          inicio: String(p.inicio),
          valorCents: Number(p.valor_cents),
          motivo: p.motivo as PagamentoPreso["motivo"],
        })),
      },
    ]),
  );
}

export const platformListarPedidosDeExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PedidoDeExclusao[]> => {
    await assertSuperAdmin(context);
    const { data, error } = (await pedidosDeExclusao()
      .select("id, user_id, email, tipo, requested_at")
      .eq("status", "pendente")
      .order("requested_at", { ascending: true })
      .limit(500)) as { data: Linha[] | null; error: { message: string } | null };
    if (error) throw new Error(error.message);
    const agora = Date.now();
    const segura = await lerOQueSegura((data ?? []).map((p) => String(p.id)));
    // fechado entre as duas leituras: já não está pendente
    const abertos = (data ?? []).filter((p) => segura[String(p.id)]);
    return abertos.map((p) => {
      const idade = Math.floor((agora - new Date(String(p.requested_at)).getTime()) / DIA_MS);
      return {
        id: String(p.id),
        user_id: String(p.user_id),
        email: (p.email as string | null) ?? null,
        tipo: String(p.tipo),
        requested_at: String(p.requested_at),
        idade_dias: idade,
        atrasado: idade >= DIAS_PARA_ALERTA,
        segura: segura[String(p.id)]!,
      };
    });
  });

/** E-mails que o banco desistiu de enviar nos últimos 30 dias (migração 20261124003522). */
export const platformAvisosNaoEntregues = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ pedidos: string[]; concluidas: number }> => {
    await assertSuperAdmin(context);
    const { data, error } = await supabaseAdmin.rpc("brizu_avisos_de_exclusao_falhos");
    if (error) throw new Error(error.message);
    const falhos = data ?? [];
    return {
      pedidos: falhos.filter((f) => f.tipo === "recebido").map((f) => f.pedido_id),
      concluidas: falhos.filter((f) => f.tipo === "concluida").length,
    };
  });

/** Respostas de concluir_pedido_de_exclusao que impedem apagar a conta. */
const IMPEDIMENTOS: Record<string, string> = {
  loja: "A conta ainda é dona de um estabelecimento: transfira o estabelecimento ou encerre-o antes de concluir.",
  assinatura:
    "Há assinatura Stripe que ainda não está encerrada: cancele-a imediatamente no Stripe e espere a confirmação (canceled).",
  concessao: "A conta concedeu assinaturas como administradora: reatribua as concessões antes.",
  horarios:
    "Ainda há horários futuros com esta pessoa, e o prazo do pedido não venceu: o estabelecimento precisa remanejar.",
  horarios_vencido:
    "Apareceram horários futuros com esta pessoa. Atualize a página e confirme de novo.",
  pagamento:
    "Há pagamento que não volta sozinho ao cliente. Atualize a página para ver qual é e como destravar.",
  nao_encontrado: "Pedido não encontrado.",
};

export const platformConcluirPedidoDeExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => conclusao.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoAcao> => {
    await assertSuperAdmin(context);
    const pedido = await lerPedido(data.id);
    if (pedido.status !== "pendente") return { ok: true, mudou: false, status: pedido.status };
    const esperado = (pedido.email ?? "EXCLUIR").trim().toLowerCase();
    if (data.confirmacao.trim().toLowerCase() !== esperado) {
      throw new Error("A confirmação não confere com o pedido: nada foi apagado.");
    }

    // .bind: a função solta perde o this do cliente (supabase-js usa this.rest)
    const rpc = (
      supabaseAdmin.rpc as unknown as (
        nome: string,
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message: string } | null }>
    ).bind(supabaseAdmin);
    const args = {
      _pedido_id: data.id,
      // a auditoria é gravada pela própria função, na mesma transação
      _ator: context.userId,
      _ator_email: (context.claims as { email?: string } | null)?.email ?? null,
      _cancelar_horarios: data.cancelarHorarios,
    };

    // LGPD (migração 20261124002010, itens 8 e 10): as fotos de perfil ficam no
    // Storage e não saem pelo CASCADE. 1) a função do banco CONFERE as
    // pré-condições com as mesmas regras, sem apagar nada; 2) com impedimento,
    // nada é tocado; 3) livre: registra a limpeza pendente das fotos, apaga a
    // conta e SÓ ENTÃO apaga as fotos; se a conta não sair, cancela o registro e
    // as fotos ficam. A reserva das fotos vale do começo ao fim: nenhum envio de
    // foto entra no meio.
    const reserva = await reservarFotos(pedido.user_id);
    if (!reserva) {
      // sem reserva: ou outra troca de foto está em andamento, ou a conta já
      // não existe (a reserva cai na chave estrangeira). Só o segundo segue.
      // Qualquer resposta que não seja "não existe" (404) aborta, inclusive uma
      // sem usuário e sem erro: seguir sem a reserva deixaria um envio de foto
      // entrar no meio.
      const { data: conta, error: erroConta } = await supabaseAdmin.auth.admin.getUserById(
        pedido.user_id,
      );
      const naoExiste = (erroConta as { status?: number } | null)?.status === 404;
      if (conta?.user || !naoExiste)
        throw new Error("A pessoa está trocando a foto agora: nada foi concluído. Tente de novo.");
    }
    try {
      const feito = await concluirComFotos(rpc, args, pedido.user_id, reserva);
      if (feito.mudou) await adiantarAvisosDeExclusao();
      return feito;
    } finally {
      if (reserva) await liberarFotos(pedido.user_id, reserva);
    }
  });

/** Conferência, conta e depois fotos; quem chama segura a reserva das fotos. */
async function concluirComFotos(
  rpc: (
    nome: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>,
  args: Record<string, unknown>,
  userId: string,
  reserva: string | null,
): Promise<ResultadoAcao> {
  const conferencia = await rpc("concluir_pedido_de_exclusao", { ...args, _so_conferir: true });
  if (conferencia.error) throw new Error(conferencia.error.message);
  if (typeof conferencia.data !== "string")
    throw new Error("Resposta inesperada ao concluir o pedido.");
  if (IMPEDIMENTOS[conferencia.data]) throw new Error(IMPEDIMENTOS[conferencia.data]);
  if (conferencia.data !== "livre") return { ok: true, mudou: false, status: conferencia.data };
  // registra a limpeza (pasta e caminhos, que somem com a conta) e confere que
  // a reserva ainda é desta operação. Sem reserva só chega aqui conta já
  // apagada: não há linha para registrar, e a limpeza pendente dela (se houver)
  // roda no fim.
  if (reserva) {
    if (!(await registrarLimpezaDeFotos(userId)) || !(await prorrogarFotos(userId, reserva))) {
      await cancelarLimpezaDeFotos(userId);
      throw new Error(
        "Não conseguimos preparar a limpeza das fotos de perfil: nada foi concluído. Tente de novo.",
      );
    }
  }

  // a função do banco confere de novo as pré-condições e apaga a conta NA
  // MESMA TRANSAÇÃO em que fecha o pedido
  const { data: resultado, error } = await rpc("concluir_pedido_de_exclusao", args);
  if (error || typeof resultado !== "string" || resultado !== "concluida") {
    // a conta ficou: as fotos também (só o registro sai)
    await cancelarLimpezaDeFotos(userId);
  }
  if (error) throw new Error(error.message);
  if (typeof resultado !== "string") throw new Error("Resposta inesperada ao concluir o pedido.");
  if (IMPEDIMENTOS[resultado]) throw new Error(IMPEDIMENTOS[resultado]);
  if (resultado !== "concluida") return { ok: true, mudou: false, status: resultado };
  // conta apagada: agora as fotos (e qualquer limpeza que tenha ficado de
  // antes). Falha do Storage aqui não desfaz a conclusão: o registro fica e a
  // rotina agendada (hook limpeza-fotos-perfil) refaz.
  // a conta já saiu: nada aqui muda a resposta (o gatilho registrou a
  // limpeza e a rotina agendada refaz)
  await limparFotosPendentes(userId).catch(() => undefined);
  return { ok: true, mudou: true, status: "concluida" };
}

export const platformCancelarPedidoDeExclusao = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => cancelamento.parse(d))
  .handler(async ({ data, context }): Promise<ResultadoAcao> => {
    await assertSuperAdmin(context);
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
