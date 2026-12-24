import { randomBytes } from "node:crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hashDoToken } from "@/lib/link-do-horario.server";

/**
 * Confirma a presença pela mesma regra do link do horário. O link criado aqui
 * nunca sai do servidor (o token é descartado): serve só para a função do banco
 * conferir que o horário ainda está de pé. false = já encerrado ou já passou.
 */
export async function confirmarPresencaDoAgendamento(appointmentId: string): Promise<boolean> {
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
