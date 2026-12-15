/**
 * Aviso por e-mail a cada passkey nova (R111, item B da decisão do
 * orquestrador em 2026-12-14). Não impede um ataque; avisa o dono da conta e
 * diz como remover. Melhor esforço: falha no envio fica no log e não desfaz o
 * cadastro (o código do e-mail já provou a posse da conta).
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/logger";
import { configuracaoPasskey } from "@/lib/passkeys-config";

function escapar(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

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
    `Uma nova chave de acesso (passkey) foi adicionada à sua conta Brizu em ${quando}: ${aparelho}.`,
    "Se foi você, não precisa fazer nada.",
    `Se não foi você, entre em ${entrar}, abra o seu perfil (ou as configurações, se você administra uma loja) e remova a chave em "Passkeys".`,
  ].join("\n\n");
  const html = `<!doctype html><html><body style="margin:0;background:#fff;">
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;line-height:1.5;max-width:560px;margin:0 auto;padding:24px;">
<h1 style="font-size:20px;margin:0 0 16px;">${escapar(assunto)}</h1>
<p>Uma nova chave de acesso (passkey) foi adicionada à sua conta Brizu em ${escapar(quando)}: <strong>${escapar(aparelho)}</strong>.</p>
<p>Se foi você, não precisa fazer nada.</p>
<p>Se não foi você, <a href="${escapar(entrar)}">entre na sua conta</a>, abra o seu perfil (ou as configurações, se você administra uma loja) e remova a chave em "Passkeys".</p>
</div></body></html>`;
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
