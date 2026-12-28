/**
 * E-mail ao cliente cujo horário caiu porque o profissional saiu (20261124003521). Só para quem o WhatsApp não alcança: sem número, ou sem WhatsApp ligado no estabelecimento.
 */
import { cancelamentoDeHorario } from "@/lib/atendimento/mensagens-whatsapp";
import { lerAviso } from "@/lib/avisos/cascata-do-lembrete.server";
import { sendEmail } from "@/lib/email/send.server";
import { renderTemplate } from "@/lib/email/templates";

const SEM_CAIXA = "@dz23.local";

/** "falhou": há endereço, e o provedor não aceitou; a fila precisa tentar de novo. Não olha a escolha de lembretes: é aviso sobre dinheiro da pessoa. */
export async function avisarCancelamentoPorEmail(entrada: {
  appointmentId: string;
  loja: string;
  quando: string;
  /** só quando o valor pago ficou para o estabelecimento devolver */
  devolucao?: { telefone: string | null };
  chave: string;
}): Promise<"enviado" | "sem_endereco" | "falhou"> {
  const aviso = await lerAviso(entrada.appointmentId);
  const para = aviso?.emailDestino;
  if (!para || para.toLowerCase().endsWith(SEM_CAIXA)) return "sem_endereco";
  const { html, text } = renderTemplate("notification", {
    message: cancelamentoDeHorario({
      nome: aviso.nome,
      loja: entrada.loja,
      quando: entrada.quando,
      devolucao: entrada.devolucao,
      aceitaResposta: false,
    }),
  });
  const envio = await sendEmail({
    to: para,
    subject: "Seu agendamento foi cancelado",
    html,
    text,
    semResposta: true,
    chaveDeIdempotencia: `cancelamento-na-saida:${entrada.chave}`,
  });
  return envio.ok ? "enviado" : "falhou";
}
