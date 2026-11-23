/**
 * Templates HTML básicos (inline). Mantenha simples.
 * Para layouts ricos, expandir com @react-email/components.
 */

const BASE_STYLE = `
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #0f172a; line-height: 1.5; max-width: 560px; margin: 0 auto; padding: 24px;
`;

function wrap(title: string, body: string): string {
  return `<!doctype html><html><body style="background:#ffffff;margin:0;">
  <div style='${BASE_STYLE}'>
    <h1 style="font-size:20px;margin:0 0 16px;">${title}</h1>
    ${body}
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;" />
    <p style="font-size:12px;color:#64748b;">DZ23 Barber — Plataforma de gestão</p>
  </div></body></html>`;
}

/**
 * SEC-EMAIL-HTML: todo campo dinâmico era interpolado cru no HTML e `link` ia
 * direto para dentro de `href="..."`, com `TemplateFnSchema` aceitando qualquer
 * string. Um membro de loja podia chamar `sendTemplateFn` para o e-mail de um
 * cliente da própria loja (permitido) passando
 * `shopName: '<a href="https://phish.tld">Confirme aqui</a>'` — e o cliente
 * recebia, do domínio verificado da DZ23, um e-mail com link de phishing
 * embutido, emprestando a reputação do remetente. O mesmo vetor valia para
 * `link` com `javascript:` ou host externo.
 */
function escapeHtml(input: unknown): string {
  if (input === null || input === undefined) return "";
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/** Hosts para os quais um link de e-mail nosso pode apontar. */
const ALLOWED_LINK_HOSTS = new Set([
  "dz23barber.com.br",
  "www.dz23barber.com.br",
  "dz23beleza.com.br",
  "www.dz23beleza.com.br",
]);

/**
 * Devolve o link apenas se for https e apontar para um host da DZ23.
 * Qualquer outra coisa (esquema `javascript:`, `data:`, host externo, URL
 * inválida) vira `undefined` e o bloco do link simplesmente não é renderizado.
 */
function safeLink(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    if (!ALLOWED_LINK_HOSTS.has(url.hostname)) return undefined;
    return escapeHtml(url.toString());
  } catch {
    return undefined;
  }
}

export type TemplateName =
  | "welcome"
  | "password-reset"
  | "invite"
  | "booking-confirmation"
  | "billing-notice"
  | "notification";

export interface TemplateData {
  name?: string;
  link?: string;
  message?: string;
  amount?: string;
  shopName?: string;
  when?: string;
  [k: string]: string | undefined;
}

export function renderTemplate(
  name: TemplateName,
  data: TemplateData = {},
): { subject: string; html: string } {
  const who = escapeHtml(data.name || "olá");
  const shopName = escapeHtml(data.shopName || "");
  const message = escapeHtml(data.message || "");
  const amount = escapeHtml(data.amount || "");
  const when = escapeHtml(data.when || "");
  const link = safeLink(data.link);

  switch (name) {
    case "welcome":
      return {
        subject: "Bem-vindo à DZ23 Barber",
        html: wrap(
          `Bem-vindo, ${who}!`,
          `<p>Sua conta foi criada com sucesso. Comece agora a gerenciar sua barbearia.</p>
           ${link ? `<p><a href="${link}">Acessar painel</a></p>` : ""}`,
        ),
      };
    case "password-reset":
      return {
        subject: "Recuperação de senha",
        html: wrap(
          "Recupere sua senha",
          `<p>Você solicitou a redefinição da sua senha.</p>
           ${link ? `<p><a href="${link}">Redefinir senha</a></p>` : ""}
           <p style="font-size:12px;color:#64748b;">Se não foi você, ignore este email.</p>`,
        ),
      };
    case "invite":
      return {
        // O assunto é texto puro: usa o valor original, sem entidades HTML.
        subject: `Você foi convidado para ${data.shopName || "uma barbearia"}`,
        html: wrap(
          "Você recebeu um convite",
          `<p>Foi convidado para participar de <strong>${shopName || "uma equipe"}</strong>.</p>
           ${link ? `<p><a href="${link}">Aceitar convite</a></p>` : ""}`,
        ),
      };
    case "booking-confirmation":
      return {
        subject: "Agendamento confirmado",
        html: wrap(
          "Seu horário está confirmado",
          `<p>Olá ${who}, seu agendamento em <strong>${shopName}</strong> foi confirmado para <strong>${when}</strong>.</p>`,
        ),
      };
    case "billing-notice":
      return {
        subject: "Aviso de cobrança",
        html: wrap(
          "Atualização de cobrança",
          `<p>${message || "Há uma atualização na sua fatura."}</p>
           ${amount ? `<p><strong>Valor:</strong> ${amount}</p>` : ""}
           ${link ? `<p><a href="${link}">Ver detalhes</a></p>` : ""}`,
        ),
      };
    case "notification":
    default:
      return {
        subject: data.message ? data.message.slice(0, 60) : "Notificação",
        html: wrap("Notificação", `<p>${message}</p>`),
      };
  }
}
