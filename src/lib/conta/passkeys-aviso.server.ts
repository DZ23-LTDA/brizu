/**
 * Aviso por e-mail a cada passkey nova (R111, item B da decisão do
 * orquestrador em 2026-12-14). Não impede um ataque; avisa o dono da conta e
 * diz como remover. Melhor esforço: falha no envio fica no log e não desfaz o
 * cadastro (o código do e-mail já provou a posse da conta).
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { sendEmail } from "@/lib/email/send.server";
import { blocoDeLink, escapeHtml, layoutDoEmail } from "@/lib/email/layout";
import { logger } from "@/lib/infra/logger";
import { configuracaoPasskey } from "@/lib/conta/passkeys-config";

/** Assunto, texto e HTML do aviso (puro: testado sem envio). */
export function montarAvisoDePasskeyNova(nomeDoAparelho: string | null, origem: string) {
  const aparelho = nomeDoAparelho ?? "um aparelho sem nome";
  const quando = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
  const entrar = `${origem}/login`;
  const assunto = "Uma nova chave de acesso foi adicionada à sua conta";
  const texto = [
    `Uma nova chave de acesso foi adicionada à sua conta Brizu em ${quando}: ${aparelho}.`,
    "Se foi você, não precisa fazer nada.",
    `Se não foi você, entre em ${entrar}, abra o seu perfil (ou as configurações, se você administra um estabelecimento) e remova a chave em "Chaves de acesso".`,
  ].join("\n\n");
  const html = layoutDoEmail({
    titulo: assunto,
    corpo: `<p>Uma nova chave de acesso foi adicionada à sua conta Brizu em ${escapeHtml(quando)}: <strong>${escapeHtml(aparelho)}</strong>.</p>
    <p>Se foi você, não precisa fazer nada.</p>
    <p>Se não foi você, entre na sua conta, abra o seu perfil (ou as configurações, se você administra um estabelecimento) e remova a chave em "Chaves de acesso".</p>
    ${blocoDeLink(entrar, "Entrar na minha conta")}`,
  });
  return { assunto, texto, html };
}

export async function avisarPasskeyNova(email: string, nomeDoAparelho: string | null) {
  try {
    const { assunto, texto, html } = montarAvisoDePasskeyNova(
      nomeDoAparelho,
      configuracaoPasskey({
        WEBAUTHN_ORIGIN: lerAmbiente("WEBAUTHN_ORIGIN"),
        PUBLIC_SITE_URL: lerAmbiente("PUBLIC_SITE_URL"),
        WEBAUTHN_RP_ID: lerAmbiente("WEBAUTHN_RP_ID"),
      }).origem,
    );
    const r = await sendEmail({ to: email, subject: assunto, text: texto, html });
    if (!r.ok) logger.warn("[passkeys] aviso de passkey nova não enviado", { motivo: r.error });
  } catch {
    logger.warn("[passkeys] aviso de passkey nova não enviado");
  }
}
