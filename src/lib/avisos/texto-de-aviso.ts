/** O formato comum dos avisos de segurança por e-mail: título, frases e um botão. */
import { curto, semLink, umaLinha } from "@/lib/avisos/email-de-lembrete";
import { blocoDeLink, escapeHtml, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";

export type TextoDeAviso = { subject: string; html: string; text: string };

/** O nome vem de cadastro livre: uma linha, curto e sem virar link. */
export const limpo = (v: string) => semLink(curto(umaLinha(v), 80));

export function montarTexto(
  titulo: string,
  frases: string[],
  link: string,
  rotulo: string,
): TextoDeAviso {
  return {
    subject: titulo,
    html: layoutDoEmail({
      titulo,
      corpo: `${frases.map((f) => `<p>${escapeHtml(f)}</p>`).join("\n    ")}
    ${blocoDeLink(link, rotulo)}`,
    }),
    text: [titulo, ...frases, linhaDeLinkEmTexto(link, rotulo)].join("\n\n"),
  };
}
