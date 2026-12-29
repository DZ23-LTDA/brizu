/**
 * O aviso ao cliente de que a hora dele mudou, por um canal só, na ordem do lembrete (WhatsApp, aparelho, e-mail) e com as
 * escolhas de quem recebe. Serve ao atraso do profissional (1.266) e à hora nova dada pela equipe (1.268).
 * Entrega incerta não cai para outro canal: melhor faltar que duplicar.
 */
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { lerAviso, vaiPorEste } from "@/lib/avisos/cascata-do-lembrete.server";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { sendEmail } from "@/lib/email/send.server";
import { renderTemplate } from "@/lib/email/templates";
import { sendPushToUser } from "@/lib/infra/push.server";
import { enviarUmaVez } from "@/lib/infra/push-uma-vez.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

export type Desfecho = "enviado" | "incerto" | "nada_saiu";
export type Envio = { eventoId: string; lojaId: string; tipo: "atraso" | "hora-nova" | "ausencia" };
export type Recado<Dito> = {
  /** é por ele que se sabe quem recebe */
  atendimento: string;
  telefone: string | null;
  /** nome da ficha: só vai para o telefone dela */
  cliente: string | null;
  mensagem: (nome: string | null, aceitaResposta: boolean) => string;
  /** o aparelho mostra com a tela bloqueada */
  resumo: string;
  /** o que esta mensagem conta ao cliente, para quem anota */
  dito: Dito;
};

const TITULO = "Seu horário mudou";
const SEM_CAIXA = "@dz23.local";

async function porWhatsApp(e: Envio, r: Recado<unknown>): Promise<Desfecho> {
  const to = paraEnvioWhatsApp(r.telefone);
  if (!to) return "nada_saiu";
  const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
  try {
    const envio = await sendText({
      to,
      text: r.mensagem(r.cliente, true),
      shopId: e.lojaId,
      externalId: e.eventoId,
      deliveryRetries: 0,
      finalidade: OPERACIONAL,
    });
    return envio.status === "sent" ? "enviado" : "incerto";
  } catch (erro) {
    return erro instanceof OutboxDeliveryUncertainError ? "incerto" : "nada_saiu";
  }
}

async function porAparelho(e: Envio, r: Recado<unknown>, conta: string): Promise<Desfecho> {
  const tag = `${e.tipo}-${r.atendimento}`;
  const envio = await enviarUmaVez(
    e.eventoId,
    new Map([
      [conta, () => sendPushToUser(conta, { title: TITULO, body: r.resumo, url: "/app", tag })],
    ]),
  );
  if (envio.sent > 0) return "enviado";
  // sem conta reservada, uma tentativa anterior pode ter chegado
  return envio.incertos > 0 || envio.recipients === 0 ? "incerto" : "nada_saiu";
}

async function porEmail(
  e: Envio,
  r: Recado<unknown>,
  nome: string | null,
  para: string,
): Promise<Desfecho> {
  const { html, text } = renderTemplate("notification", { message: r.mensagem(nome, false) });
  const envio = await sendEmail({
    to: para,
    subject: TITULO,
    html,
    text,
    semResposta: true,
    chaveDeIdempotencia: `${e.tipo}:${e.eventoId}`,
  });
  if (envio.ok) return "enviado";
  const recusado =
    envio.semEnvio || (envio.status !== undefined && envio.status >= 400 && envio.status < 500);
  return recusado ? "nada_saiu" : "incerto";
}

/**
 * `ler` devolve o recado como está agora, ou null quando não há mais o que dizer (a hora mudou de novo, o horário caiu ou
 * começou). Devolve null quando nada saiu por isso; `dito` é o que a mensagem deste desfecho contou.
 */
export async function avisarPorUmCanal<Dito>(
  e: Envio,
  ler: () => Promise<Recado<Dito> | null>,
): Promise<{ desfecho: Desfecho; dito: Dito | null } | null> {
  let desfecho: Desfecho = "nada_saiu";
  let dito: Dito | null = null;
  const reler = async () => {
    const recado = await ler();
    return recado && { recado, aviso: await lerAviso(recado.atendimento) };
  };
  for (const canal of ["whatsapp", "push", "email"] as const) {
    // relê antes de cada canal: a hora, o cancelamento ou a escolha da pessoa podem ter mudado no meio
    const agora = await reler().catch((erro: unknown) => {
      // depois de um envio, a fila não pode repetir o evento por causa de uma leitura
      if (desfecho === "nada_saiu") throw erro;
      return null;
    });
    if (!agora) {
      if (desfecho === "nada_saiu") return null;
      break;
    }
    const { recado, aviso } = agora;
    if (!aviso || !vaiPorEste(aviso.modos[canal], desfecho !== "nada_saiu")) continue;
    let r: Desfecho | null = null;
    if (canal === "whatsapp") {
      if (recado.telefone) r = await porWhatsApp(e, recado);
    } else if (canal === "push") {
      if (aviso.usuarioId) r = await porAparelho(e, recado, aviso.usuarioId);
    } else if (aviso.emailDestino && !aviso.emailDestino.toLowerCase().endsWith(SEM_CAIXA)) {
      r = await porEmail(e, recado, aviso.nome, aviso.emailDestino);
    }
    // "sempre" pode somar canais: um confirmado vale mais que um incerto
    if (r === "enviado" || (r === "incerto" && desfecho === "nada_saiu")) {
      desfecho = r;
      dito = recado.dito;
    }
  }
  return { desfecho, dito };
}
