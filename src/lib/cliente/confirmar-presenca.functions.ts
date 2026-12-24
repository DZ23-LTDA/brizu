/**
 * "Vou comparecer" pela conta do cliente (Meus agendamentos). Até aqui só quem
 * abria o link do horário podia confirmar. O banco tem UMA regra de confirmação
 * (brizu_link_confirmar_presenca: horário de pé e ainda por vir); este caminho a
 * reaproveita depois de provar, pela sessão do cliente, que o agendamento é dele.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type RespostaDaPresenca =
  | { ok: true }
  | { ok: false; motivo: "nao_encontrado" | "encerrado" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const confirmarMinhaPresenca = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string }) =>
    z.object({ appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDaPresenca> => {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(`presenca-no-app:${context.userId}`, 60, 3600);
    if (!limite.allowed) throw new Error("rate_limit_exceeded");
    // Posse como CLIENTE, o mesmo predicado da lista de Meus agendamentos
    // (eh_agendamento_do_usuario): agendamento feito pela própria conta
    // (agendado_por) ou de uma ficha dela. Só a RLS não basta: a equipe da loja
    // também lê agendamentos, e não pode confirmar presença pelo cliente.
    if (!UUID.test(context.userId)) throw new Error("presenca_usuario_invalido");
    const { data: fichas, error: erroFichas } = await context.supabase
      .from("clients")
      .select("id")
      .or(`auth_user_id.eq.${context.userId},user_id.eq.${context.userId}`);
    if (erroFichas) throw new Error("presenca_leitura_falhou");
    const ids = (fichas ?? []).map((f) => f.id).filter((id) => UUID.test(id));
    const meus = [`agendado_por.eq.${context.userId}`];
    if (ids.length > 0) meus.push(`client_id.in.(${ids.join(",")})`);
    const { data: linha, error } = await context.supabase
      .from("appointments")
      .select("id")
      .eq("id", data.appointmentId)
      .or(meus.join(","))
      .maybeSingle();
    if (error) throw new Error("presenca_leitura_falhou");
    if (!linha) return { ok: false, motivo: "nao_encontrado" };
    const { confirmarPresencaDoAgendamento } =
      await import("@/lib/cliente/confirmar-presenca.server");
    return (await confirmarPresencaDoAgendamento(data.appointmentId))
      ? { ok: true }
      : { ok: false, motivo: "encerrado" };
  });
