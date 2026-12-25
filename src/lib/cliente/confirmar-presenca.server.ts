import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hashDoToken } from "@/lib/link-do-horario.server";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";
import type { FontesDaPresenca, LinhaDePresenca } from "@/lib/cliente/confirmar-presenca.logica";

/**
 * Confirma pela mesma regra do link do horário. O link criado aqui NUNCA sai do
 * servidor: o token só existe nesta função (não é devolvido, gravado nem
 * registrado em log; ao banco vai só o hash) e é descartado ao terminar. O link
 * vale até o fim do atendimento ou até o cancelamento, como qualquer link do
 * horário; vazado, serviria para ver, confirmar, cancelar e remarcar esse horário.
 * Por isso só se cria quando há o que confirmar (a decisão já filtrou o resto).
 * false = a regra do banco não confirmou (encerrado).
 */
async function criarLinkEConfirmar(appointmentId: string): Promise<boolean> {
  const hash = hashDoToken(randomBytes(32).toString("base64url"));
  const { data: criado, error: erroCriar } = await supabaseAdmin.rpc(
    "brizu_criar_link_do_horario",
    { _appointment_id: appointmentId, _hash: hash },
  );
  if (erroCriar) throw new Error("presenca_link_falhou");
  if (!criado) return false;
  const { data, error } = await supabaseAdmin.rpc("brizu_link_confirmar_presenca", {
    _hash: hash,
  });
  if (error) throw new Error("presenca_confirmar_falhou");
  return data === true;
}

/**
 * Toque duplo ou duas abas ao mesmo tempo no MESMO horário dividem uma só confirmação
 * neste processo: um só link descartável por rodada (o banco confirma uma vez só).
 */
const emAndamento = new Map<string, Promise<boolean>>();
function confirmarPeloLinkDescartavel(appointmentId: string): Promise<boolean> {
  const andamento = emAndamento.get(appointmentId);
  if (andamento) return andamento;
  const pedido = criarLinkEConfirmar(appointmentId).finally(() =>
    emAndamento.delete(appointmentId),
  );
  emAndamento.set(appointmentId, pedido);
  return pedido;
}

/** Fontes ligadas ao banco: leitura e posse com a sessão DO USUÁRIO, confirmação pelo servidor. */
export function fontesReaisDaPresenca(doUsuario: SupabaseClient, userId: string): FontesDaPresenca {
  return {
    limitar: async () => (await checkRateLimit(`presenca-no-app:${userId}`, 60, 3600)).allowed,
    ler: async (id) => {
      const { data, error } = await doUsuario
        .from("appointments")
        .select("id, status, starts_at, client_confirmed_at, client_id, agendado_por")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error("presenca_leitura_falhou");
      return (data as LinhaDePresenca | null) ?? null;
    },
    ehMeu: async (linha) => {
      const { data, error } = await doUsuario.rpc("eh_agendamento_do_usuario", {
        _client_id: linha.client_id as string,
        _agendado_por: linha.agendado_por as string,
      });
      if (error) throw new Error("presenca_posse_falhou");
      return data === true;
    },
    confirmar: confirmarPeloLinkDescartavel,
  };
}
