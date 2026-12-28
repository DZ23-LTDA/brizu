/**
 * Modelos de e-mail do Brizu: HTML acessível (src/lib/email/layout.ts) e a versão
 * em texto puro, sempre juntos. Mantenha simples; para layouts ricos, expandir
 * com @react-email/components.
 */
import {
  blocoDeCitacao,
  blocoDeLink,
  escapeHtml,
  layoutDoEmail,
  linhaDeLinkEmTexto,
} from "@/lib/email/layout";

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

/** Hosts para os quais um link de e-mail nosso pode apontar. */
const ALLOWED_LINK_HOSTS = new Set(["brizu.com.br", "www.brizu.com.br"]);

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
    return url.toString();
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
  | "trial-notice"
  | "review-reply"
  | "notification";

interface TemplateData {
  name?: string;
  link?: string;
  message?: string;
  amount?: string;
  shopName?: string;
  when?: string;
  [k: string]: string | undefined;
}

const AVISO_PADRAO = "Você tem uma nova notificação no Brizu.";

interface EmailRenderizado {
  subject: string;
  html: string;
  /** a mesma mensagem em texto puro, com os links por extenso */
  text: string;
}

export function renderTemplate(name: TemplateName, data: TemplateData = {}): EmailRenderizado {
  const nome = data.name?.trim() || "";
  // vai também para o assunto: sem quebra de linha
  const loja = data.shopName?.replace(/\s+/g, " ").trim() || "";
  const mensagem = data.message?.trim() || "";
  const valor = data.amount?.trim() || "";
  const quando = data.when?.trim() || "";
  const link = safeLink(data.link);
  // "Olá, Maria" com nome; só "Olá" sem (nunca "Olá, olá")
  const ola = nome ? `Olá, ${nome}` : "Olá";

  switch (name) {
    case "welcome": {
      const titulo = nome ? `Bem-vindo ao Brizu, ${nome}!` : "Bem-vindo ao Brizu!";
      return {
        subject: "Bem-vindo ao Brizu",
        html: layoutDoEmail({
          titulo: titulo,
          corpo: `<p>Sua conta foi criada. Agora você já pode organizar a agenda e os clientes da sua empresa.</p>
    ${link ? blocoDeLink(link, "Abrir o painel do Brizu") : ""}`,
        }),
        text: [
          titulo,
          "Sua conta foi criada. Agora você já pode organizar a agenda e os clientes da sua empresa.",
          link ? linhaDeLinkEmTexto(link, "Abrir o painel do Brizu") : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      };
    }
    case "password-reset":
      return {
        subject: "Redefinir a senha do Brizu",
        html: layoutDoEmail({
          titulo: "Redefinir a senha",
          corpo: `<p>Recebemos um pedido para redefinir a senha da sua conta no Brizu.</p>
    ${link ? blocoDeLink(link, "Escolher uma nova senha") : ""}
    <p>Se você não pediu, ignore este e-mail: sua senha continua a mesma.</p>`,
        }),
        text: [
          "Redefinir a senha",
          "Recebemos um pedido para redefinir a senha da sua conta no Brizu.",
          link ? linhaDeLinkEmTexto(link, "Escolher uma nova senha") : "",
          "Se você não pediu, ignore este e-mail: sua senha continua a mesma.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      };
    case "invite": {
      const empresa = loja || "uma equipe";
      return {
        // O assunto é texto puro: usa o valor original, sem entidades HTML.
        subject: `Você foi convidado para ${loja || "uma equipe"}`,
        html: layoutDoEmail({
          titulo: "Você recebeu um convite",
          corpo: `<p>Convidaram você para participar de <strong>${escapeHtml(empresa)}</strong> no Brizu.</p>
    ${link ? blocoDeLink(link, "Aceitar o convite") : ""}`,
        }),
        text: [
          "Você recebeu um convite",
          `Convidaram você para participar de ${empresa} no Brizu.`,
          link ? linhaDeLinkEmTexto(link, "Aceitar o convite") : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      };
    }
    case "booking-confirmation": {
      const onde = loja ? ` em ${loja}` : "";
      const quandoTexto = quando ? ` para ${quando}` : "";
      return {
        subject: "Agendamento confirmado",
        html: layoutDoEmail({
          titulo: "Seu horário está confirmado",
          corpo: `<p>${escapeHtml(ola)}! Seu agendamento${escapeHtml(onde)} foi confirmado${quando ? ` para <strong>${escapeHtml(quando)}</strong>` : ""}.</p>
    <p>Para remarcar ou cancelar, responda a mensagem que você recebeu da empresa ou fale com ela pelo telefone.</p>`,
        }),
        text: [
          "Seu horário está confirmado",
          `${ola}! Seu agendamento${onde} foi confirmado${quandoTexto}.`,
          "Para remarcar ou cancelar, responda a mensagem que você recebeu da empresa ou fale com ela pelo telefone.",
        ].join("\n\n"),
      };
    }
    case "billing-notice": {
      const aviso = mensagem || "Há uma atualização na sua fatura.";
      return {
        subject: "Aviso sobre a cobrança do Brizu",
        html: layoutDoEmail({
          titulo: "Aviso sobre a cobrança",
          corpo: `<p>${escapeHtml(aviso)}</p>
    ${valor ? `<p><strong>Valor:</strong> ${escapeHtml(valor)}</p>` : ""}
    ${link ? blocoDeLink(link, "Ver a fatura e o plano") : ""}`,
        }),
        text: [
          "Aviso sobre a cobrança",
          aviso,
          valor ? `Valor: ${valor}` : "",
          link ? linhaDeLinkEmTexto(link, "Ver a fatura e o plano") : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      };
    }
    case "trial-notice": {
      const titulo = data.title?.trim() || "Seu teste do Brizu";
      const paragrafos = (mensagem || "Há uma atualização no seu teste grátis.")
        .split("\n\n")
        .filter(Boolean);
      return {
        subject: titulo,
        html: layoutDoEmail({
          titulo,
          corpo: `${paragrafos.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n    ")}
    ${link ? blocoDeLink(link, "Escolher um plano") : ""}`,
        }),
        text: [titulo, ...paragrafos, link ? linhaDeLinkEmTexto(link, "Escolher um plano") : ""]
          .filter(Boolean)
          .join("\n\n"),
      };
    }
    case "review-reply": {
      const empresa = loja || "A empresa";
      const titulo = `${empresa} respondeu sua avaliação`;
      // sem o texto da resposta não se inventa uma em nome da loja
      const fim = mensagem ? ":" : ".";
      return {
        subject: titulo,
        html: layoutDoEmail({
          titulo,
          corpo: `<p>${escapeHtml(ola)}.</p><p>${escapeHtml(empresa)} respondeu sua avaliação${fim}</p>
    ${mensagem ? blocoDeCitacao(escapeHtml(mensagem)) : ""}`,
        }),
        text: [
          titulo,
          `${ola}.`,
          `${empresa} respondeu sua avaliação${fim}`,
          mensagem ? `"${mensagem}"` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      };
    }
    case "notification":
    default:
      return {
        subject: mensagem
          ? Array.from(mensagem.replace(/\s+/g, " ")).slice(0, 60).join("")
          : "Notificação do Brizu",
        html: layoutDoEmail({
          titulo: "Notificação do Brizu",
          corpo: `<p>${escapeHtml(mensagem || AVISO_PADRAO)}</p>`,
        }),
        text: ["Notificação do Brizu", mensagem || AVISO_PADRAO].join("\n\n"),
      };
  }
}
