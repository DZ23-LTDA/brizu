/**
 * O link "Continuar por aqui" dos e-mails com código, lido pela tela. Ele prova que quem o abriu lê aquela caixa, e só isso: nada nele
 * diz quem pediu o e-mail. Abrir não gasta nem confirma. Quem confere a assinatura e gasta é o servidor (link-da-caixa.server.ts).
 */
import { z } from "zod";

export const TETO_DA_CAIXA_POR_DIA = 5;
export const CAIXA_CHEIA =
  "Já mandamos muitos códigos para este e-mail hoje. Abra o mais recente e toque em Continuar por aqui, ou use outro e-mail.";
export const LINK_RECUSADO =
  "Não foi possível usar este link. Ele vale por 24 horas e serve uma vez. Tente de novo ou peça um código novo.";

/** O que o servidor recebe da tela: basta caber. */
export const linkDaCaixa = z.string().min(1).max(1200);

const Conteudo = z.object({
  email: z.string().email().max(254),
  /** em segundos */
  vence: z.number().int(),
  id: z.string().uuid(),
});
export type ConteudoDoLink = z.infer<typeof Conteudo>;

/** Sem conferir a assinatura: serve para mostrar o endereço e avisar que venceu. null = incompleto. */
export function lerLinkDaCaixa(link: string): ConteudoDoLink | null {
  try {
    const base = link.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(base), (c) => c.charCodeAt(0));
    return Conteudo.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

export const venceu = (c: ConteudoDoLink) => c.vence * 1000 <= Date.now();
