/** Retorno sugerido de um atendimento (3484). Quem pode ver e mudar é decidido no banco. */
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

const formaDoRetorno = z.object({
  data: z.string().nullable(),
  dias_do_servico: z.number().nullable(),
  ajustado: z.boolean(),
  situacao: z.enum(["pending", "sending", "sent", "uncertain", "not_sent"]),
  hoje: z.string(),
  ate: z.string(),
  pode_mudar: z.boolean(),
});
export type RetornoDoAtendimento = z.infer<typeof formaDoRetorno>;

export async function lerRetorno(appointmentId: string): Promise<RetornoDoAtendimento> {
  const { data, error } = await supabase.rpc("brizu_retorno_do_atendimento", {
    _appointment_id: appointmentId,
  });
  if (error) throw error;
  return formaDoRetorno.parse(data);
}

/** `dia` nulo tira o retorno deste atendimento. */
export async function ajustarRetorno(
  appointmentId: string,
  dia: string | null,
): Promise<RetornoDoAtendimento> {
  const { data, error } = await supabase.rpc("brizu_ajustar_retorno", {
    _appointment_id: appointmentId,
    _data: dia,
  });
  if (error) throw error;
  return formaDoRetorno.parse(data);
}

const ERROS: Record<string, string> = {
  forbidden: "Seu acesso não permite mudar este retorno.",
  plano_sem_acesso: "O plano do estabelecimento não permite mudar agora.",
  atendimento_sem_retorno: "Este atendimento não está concluído. Atualize a agenda.",
  data_fora_do_prazo: "Escolha uma data depois de hoje e até um ano depois do atendimento.",
  convite_ja_saiu: "O convite deste retorno já saiu.",
};

export function textoDoErroDoRetorno(erro: unknown): string {
  const mensagem = (erro as { message?: string } | null)?.message ?? "";
  return ERROS[mensagem] ?? "Não foi possível salvar. Confira a conexão e tente de novo.";
}
