/**
 * O caminho comum dos lembretes à responsável pelo estabelecimento (cobrança e fim do teste grátis). Cada um sai uma vez:
 * a linha em brizu_lembretes_cobranca (estabelecimento, tipo, vencimento) é reservada ANTES do envio e marcada como
 * entregue depois. Nenhum canal entregou: a reserva é solta na hora. Reserva não entregue há mais de 15 minutos (o
 * processo caiu no meio) é retomada pela execução seguinte; no pior caso sai repetido.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";

/** Reserva não entregue há mais que isso é retomada. */
export const RESERVA_EXPIRA_MS = 15 * 60 * 1000;

export type ResultadoDosLembretes = {
  verificadas: number;
  enviados: number;
  falhas: number;
  semCanal: number;
};

type Lembrete = { shopId: string; tipo: string; vencimento: string };

/**
 * Reserva, confere de novo e envia. `aindaVale` lê o banco depois da reserva: quem pagou, cancelou ou teve o prazo mudado
 * nesse intervalo não recebe nada. `enviar` devolve os canais que entregaram.
 */
export async function enviarUmaVez(
  { shopId, tipo, vencimento }: Lembrete,
  aindaVale: () => Promise<"sim" | "nao" | "erro">,
  enviar: () => Promise<string[]>,
  r: ResultadoDosLembretes,
): Promise<void> {
  // o horário DESTA reserva identifica quem reservou e conta os 15 min de cada estabelecimento
  const reservaEm = new Date().toISOString();
  const reserva = await supabaseAdmin
    .from("brizu_lembretes_cobranca")
    .insert({ shop_id: shopId, tipo, vencimento, reservado_em: reservaEm })
    .select("shop_id")
    .maybeSingle();
  if (reserva.error) {
    if (reserva.error.code !== "23505") {
      r.falhas++;
      return;
    }
    // já existe: só retoma se NÃO foi entregue e a reserva está velha
    const retomada = await supabaseAdmin
      .from("brizu_lembretes_cobranca")
      .update({ reservado_em: reservaEm })
      .eq("shop_id", shopId)
      .eq("tipo", tipo)
      .eq("vencimento", vencimento)
      .eq("entregue", false)
      .lt("reservado_em", new Date(Date.parse(reservaEm) - RESERVA_EXPIRA_MS).toISOString())
      .select("shop_id")
      .maybeSingle();
    if (retomada.error) r.falhas++;
    if (retomada.error || !retomada.data) return;
  }

  // só a PRÓPRIA reserva: se outra execução a retomou, o horário mudou e nada é apagado
  const soltar = () =>
    supabaseAdmin
      .from("brizu_lembretes_cobranca")
      .delete()
      .eq("shop_id", shopId)
      .eq("tipo", tipo)
      .eq("vencimento", vencimento)
      .eq("entregue", false)
      .eq("reservado_em", reservaEm);

  let canais: string[];
  try {
    const vale = await aindaVale();
    if (vale !== "sim") {
      if (vale === "erro") r.falhas++;
      await soltar();
      return;
    }
    canais = await enviar();
  } catch {
    // um estabelecimento com erro não para os seguintes
    r.falhas++;
    logger.error("[lembretes] aviso não enviado", { shopId, tipo });
    await soltar();
    return;
  }
  if (canais.length === 0) {
    // sem e-mail nem push, ou provedor fora: registrado, mas não é erro da rotina (senão um estabelecimento sem
    // contato a derrubaria todo dia); a próxima execução tenta de novo
    r.semCanal++;
    logger.warn("[lembretes] nenhum canal entregou", { shopId, tipo });
    await soltar();
    return;
  }
  const marca = await supabaseAdmin
    .from("brizu_lembretes_cobranca")
    .update({ canais, entregue: true, entregue_em: new Date().toISOString() })
    .eq("shop_id", shopId)
    .eq("tipo", tipo)
    .eq("vencimento", vencimento)
    .eq("entregue", false)
    .eq("reservado_em", reservaEm)
    .select("shop_id")
    .maybeSingle();
  if (marca.error) {
    // entregue, mas sem a marca: será retomado depois de 15 min (repetido)
    r.falhas++;
    logger.warn("[lembretes] entrega não registrada", { shopId, tipo });
    return;
  }
  if (!marca.data) {
    logger.warn("[lembretes] reserva retomada por outra execução", { shopId, tipo });
    return;
  }
  r.enviados++;
}

/**
 * E-mail e push à responsável. O push abre a tela da assinatura (ou a `push.tela`), nunca a página de planos: no
 * aplicativo não se vende plano (src/lib/infra/app-nativo.ts). Com `soComEmail`, o e-mail que falha segura também o
 * push: os dois saem na rodada seguinte. Sem isso, o push sozinho marcaria como entregue um aviso cujo e-mail nunca
 * sairia.
 */
export async function avisarDona(
  { shopId, donaId }: { shopId: string; donaId: string },
  tipo: string,
  email: { assunto: string; html: string; text: string },
  push: { titulo: string; texto: string; tela?: "assinaturas" | "hoje" },
  soComEmail = false,
): Promise<string[]> {
  const canais: string[] = [];
  let emailFalhou = false;
  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(donaId);
    if (error) emailFalhou = true;
    const para = data?.user?.email;
    if (para) {
      emailFalhou = true;
      const { sendEmail } = await import("@/lib/email/send.server");
      const envio = await sendEmail({
        to: para,
        subject: email.assunto,
        html: email.html,
        text: email.text,
        tags: [{ name: "tipo", value: tipo }],
      });
      if (envio.ok) {
        canais.push("email");
        emailFalhou = false;
      }
    }
  } catch {
    emailFalhou = true;
  }
  if (soComEmail && emailFalhou) return canais;
  try {
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    const r = await sendPushToUser(donaId, {
      title: push.titulo,
      body: push.texto,
      url: linkParaATelaDaLoja(shopId, push.tela ?? "assinaturas"),
    });
    if (r.sent > 0) canais.push("push");
  } catch {
    // sem push
  }
  return canais;
}
