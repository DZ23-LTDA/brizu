import { z } from "zod";

import { supabase } from "@/integrations/supabase/client";

/**
 * Resgate de cupom no agendamento (cliente logado dono do atendimento, ou a
 * equipe da loja). Chama a RPC public.brizu_resgatar_cupom_no_agendamento
 * (20261124003626), que embute o desconto no preço líquido e NÃO acumula com a
 * promoção (vale o maior). É idempotente por atendimento.
 *
 * O tipo do retorno fica aqui (zod) enquanto o types.ts gerado está defasado;
 * quando o types.ts incluir a RPC, o cast `as never` sai e o zod continua como
 * guarda de runtime da resposta do banco.
 */

// a RPC devolve TABLE(...): uma linha só
const LinhaDoResgate = z.object({
  ok: z.boolean(),
  discount_cents: z.number().int(),
  price: z.coerce.number(),
  reason: z.string().nullable(),
});

export type ResgateDeCupom = {
  ok: boolean;
  /** desconto embutido no atendimento, em centavos */
  descontoCents: number;
  /** preço líquido do atendimento depois do resgate, em reais */
  preco: number;
  /** código do motivo quando não aplicou (null quando aplicou) */
  motivo: string | null;
  /** mensagem pronta para a tela */
  mensagem: string;
};

const MENSAGENS: Record<string, string> = {
  nao_encontrado: "Cupom não encontrado neste estabelecimento.",
  inativo: "Este cupom está desativado.",
  expirado: "Este cupom já venceu.",
  limite_atingido: "Este cupom atingiu o limite de usos.",
  desconto_atual_maior: "O desconto que você já tem é maior ou igual ao deste cupom.",
  ja_resgatado_neste_agendamento: "Este cupom já está aplicado neste agendamento.",
  atendimento_nao_encontrado: "Não encontramos este agendamento.",
  agendamento_nao_ajustavel: "Este agendamento não aceita mais desconto.",
  ja_tem_comanda: "Este agendamento já virou uma comanda; use o cupom no atendimento com a equipe.",
  sem_valor: "Este agendamento não tem valor para descontar.",
};

function mensagemDoMotivo(ok: boolean, motivo: string | null): string {
  if (ok) {
    return motivo === "ja_resgatado_neste_agendamento"
      ? "Cupom já aplicado neste agendamento."
      : "Cupom aplicado. O desconto entrou no valor do agendamento.";
  }
  if (motivo && MENSAGENS[motivo]) return MENSAGENS[motivo];
  return "Não foi possível aplicar o cupom.";
}

/**
 * Resgata o cupom no atendimento recém-criado. Lança só em falha de rede/permissão
 * (o chamador decide o que dizer); um motivo de negócio volta em `ok: false`.
 */
export async function resgatarCupomNoAgendamento(
  appointmentId: string,
  codigo: string,
): Promise<ResgateDeCupom> {
  const { data, error } = await supabase.rpc(
    "brizu_resgatar_cupom_no_agendamento" as never,
    {
      _appointment_id: appointmentId,
      _code: codigo,
    } as never,
  );
  if (error) throw error;

  // RPC que devolve TABLE: array com uma linha
  const linhas = z.array(LinhaDoResgate).min(1).parse(data);
  const linha = linhas[0]!;
  return {
    ok: linha.ok,
    descontoCents: linha.discount_cents,
    preco: linha.price,
    motivo: linha.reason,
    mensagem: mensagemDoMotivo(linha.ok, linha.reason),
  };
}
