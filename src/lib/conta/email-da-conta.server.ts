import { AVISO_EMAIL_JA_TEM_CONTA } from "@/lib/conta/email-verdadeiro";
import { criarLinkDaCaixa } from "@/lib/conta/link-da-caixa.server";
import { PUBLIC_APP_URL } from "@/lib/infra/public-url";
import { blocoDeLink, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";

const ABERTURA = "Use este código para colocar este e-mail na sua conta";
const PRAZOS =
  "O código vale por 15 minutos. Se ele vencer, toque em “Continuar por aqui”: o botão vale por 24 horas e serve uma vez.";
const NAO_FUI_EU =
  "Se não foi você, ignore. O pedido só anda com o código ou o botão deste e-mail: não passe nenhum dos dois a ninguém.";

/** O código, ou o aviso a quem já tem conta com o e-mail: quem pediu lê a mesma coisa nos dois casos. */
export function montarEmailDaConta(
  caso: { codigo: string; link: string } | "ja_existe",
  entrar: string,
) {
  if (caso === "ja_existe") {
    const titulo = "Você já tem uma conta no Brizu";
    return {
      subject: titulo,
      html: layoutDoEmail({
        titulo,
        corpo: `<p>${AVISO_EMAIL_JA_TEM_CONTA}</p>
    ${blocoDeLink(entrar, "Entrar com este e-mail")}
    <p>Se não foi você, ignore este e-mail: nada mudou na sua conta.</p>`,
      }),
      text: [
        titulo,
        AVISO_EMAIL_JA_TEM_CONTA,
        linhaDeLinkEmTexto(entrar, "Entrar com este e-mail"),
        "Se não foi você, ignore este e-mail: nada mudou na sua conta.",
      ].join("\n\n"),
    };
  }
  const titulo = "Seu código do Brizu";
  return {
    // o código não vai no assunto: ele aparece na tela bloqueada
    subject: titulo,
    html: layoutDoEmail({
      titulo,
      corpo: `<p>${ABERTURA}:</p>
    <p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:16px 0;">${caso.codigo}</p>
    <p>${PRAZOS}</p>
    ${blocoDeLink(caso.link, "Continuar por aqui")}
    <p>${NAO_FUI_EU}</p>`,
    }),
    text: [
      titulo,
      `${ABERTURA}: ${caso.codigo}`,
      PRAZOS,
      linhaDeLinkEmTexto(caso.link, "Continuar por aqui"),
      NAO_FUI_EU,
    ].join("\n\n"),
  };
}

export async function enviarEmailDaConta(para: string, caso: { codigo: string } | "ja_existe") {
  const conteudo =
    caso === "ja_existe" ? caso : { ...caso, link: await criarLinkDaCaixa("primeiro_email", para) };
  const r = await sendEmail({
    to: para,
    ...montarEmailDaConta(conteudo, `${PUBLIC_APP_URL}/login`),
  });
  return r.ok;
}
