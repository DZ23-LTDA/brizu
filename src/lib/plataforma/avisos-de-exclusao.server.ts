/**
 * E-mail de exclusão de conta, pela fila do banco (migração 20261124003522). Quem enfileira, decide o destinatário e
 * conta as tentativas é o banco; aqui só o texto e o envio. A chave de idempotência é o id da linha: quando o
 * provedor aceita e a resposta se perde, a nova tentativa não manda outro e-mail.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { layoutDoEmail } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";
import { MARCA } from "@/lib/infra/marca";
import { logger } from "@/lib/infra/logger";

/** Cada envio espera até 10 s e a rotina tem 55 s. */
const POR_RODADA = 5;
/** Na ação da pessoa ela espera um envio só: a fila entrega primeiro o aviso nunca tentado. */
const NA_ACAO = 1;

const AVISOS = {
  recebido: {
    assunto: "Recebemos seu pedido de exclusão da conta",
    texto:
      "Recebemos o pedido para excluir sua conta do Brizu. A nossa equipe conclui em até 15 dias; até lá a conta segue ativa. Para desistir, entre na conta, abra Excluir minha conta e toque em Desistir da exclusão. Se não foi você quem pediu, faça isso dentro desse prazo e troque sua senha. Horários já marcados não são cancelados pelo pedido.",
  },
  concluida: {
    assunto: "Sua conta foi excluída",
    texto: `Sua conta do Brizu foi excluída. Horários que você não cancelou continuam marcados no estabelecimento. Se não foi você quem pediu, escreva para ${MARCA.emailContato}.`,
  },
} as const;

type Item = { id: string; tipo: keyof typeof AVISOS; destino: string };
type Resultado = "enviado" | "recusado" | "falhou" | "sem_envio";

/** Recusa do provedor que repetir não muda (configuração, limite e pedido em andamento passam). */
const definitiva = (status: number | undefined) =>
  status !== undefined && status >= 400 && status < 500 && ![401, 403, 409, 429].includes(status);

async function enviar(item: Item): Promise<Resultado> {
  const { assunto, texto } = AVISOS[item.tipo];
  const r = await sendEmail({
    to: item.destino,
    subject: assunto,
    text: texto,
    html: layoutDoEmail({ titulo: assunto, corpo: `<p class="texto">${texto}</p>` }),
    chaveDeIdempotencia: `exclusao/${item.id}`,
  });
  if (r.ok) return "enviado";
  if (r.semEnvio) return "sem_envio";
  return definitiva(r.status) ? "recusado" : "falhou";
}

/** Um por vez: entre a reserva e o envio a pessoa pode desistir, e a lista inteira esticaria essa janela. */
async function reservarProximo(): Promise<Item | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_avisos_de_exclusao_a_enviar", {
    _limite: 1,
  });
  if (error || !Array.isArray(data)) throw new Error("deletion_notice_queue_read_failed");
  return (data as unknown as Item[])[0] ?? null;
}

export async function enviarAvisosDeExclusao(
  limite = POR_RODADA,
): Promise<Record<Resultado, number>> {
  const resumo: Record<Resultado, number> = { enviado: 0, recusado: 0, falhou: 0, sem_envio: 0 };
  for (let feitos = 0; feitos < limite; feitos++) {
    const item = await reservarProximo();
    if (!item) break;
    let resultado: Resultado;
    try {
      resultado = await enviar(item);
    } catch {
      resultado = "falhou";
    }
    resumo[resultado]++;
    const gravado = await supabaseAdmin.rpc("brizu_registrar_aviso_de_exclusao", {
      _id: item.id,
      _resultado: resultado,
    });
    // sem registro a reserva vence e o item volta; a chave de idempotência segura a repetição
    if (gravado.error) logger.error("[avisos-de-exclusao] resultado não gravado", { id: item.id });
  }
  return resumo;
}

/** Logo depois de pedir ou concluir. O pedido já vale: falha aqui fica para a rotina. */
export async function adiantarAvisosDeExclusao(): Promise<void> {
  try {
    await enviarAvisosDeExclusao(NA_ACAO);
  } catch {
    logger.warn("[avisos-de-exclusao] envio não adiantado; a rotina tenta de novo");
  }
}
