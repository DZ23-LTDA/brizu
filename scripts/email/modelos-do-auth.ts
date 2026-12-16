/**
 * Fonte dos modelos de e-mail do Supabase Auth (confirmação, convite, senha,
 * link mágico com código, troca de e-mail), na mesma casca acessível dos demais
 * e-mails do Brizu (src/lib/email/layout.ts).
 *
 * Os arquivos de supabase/templates/ são GERADOS daqui e versionados (o Supabase
 * local lê pelo config.toml; a produção recebe por colagem no painel, ver
 * docs/deploy/modelos-de-email-do-auth.md). Depois de mudar um texto:
 *
 *   GERAR_MODELOS=1 npx vitest run tests/unit/modelos-do-auth.test.ts
 *
 * O teste reprova se os arquivos não baterem com esta fonte.
 *
 * `{{ .X }}` é variável do Go (o Auth preenche e escapa). O Auth só envia HTML:
 * a versão .txt fica em supabase/templates/texto para quem precisar dela
 * (leitura, outro provedor) e para o contrato.
 */
import {
  blocoDeLink,
  CORES_CLARAS,
  layoutDoEmail,
  linhaDeLinkEmTexto,
} from "../../src/lib/email/layout";

const LINK = "{{ .ConfirmationURL }}";
const CODIGO = "{{ .Token }}";

export type ModeloDoAuth = {
  /** tipo no config.toml e no painel do Supabase */
  tipo: "confirmation" | "invite" | "recovery" | "magic_link" | "email_change";
  arquivo: string;
  assunto: string;
  html: string;
  texto: string;
};

type Entrada = {
  tipo: ModeloDoAuth["tipo"];
  arquivo: string;
  assunto: string;
  titulo: string;
  antes: string;
  rotulo: string;
  /** o código de uso único, depois do botão */
  comCodigo?: boolean;
  depois: string[];
};

function montar(m: Entrada): ModeloDoAuth {
  const paragrafo = (t: string) => `<p>${t}</p>`;
  const codigo = m.comCodigo
    ? `<p>Se o Brizu pediu um código, digite este:</p>
    <p class="texto" style="font-size:28px;font-weight:bold;letter-spacing:4px;color:${CORES_CLARAS.texto};">${CODIGO}</p>`
    : "";
  return {
    tipo: m.tipo,
    arquivo: m.arquivo,
    assunto: m.assunto,
    html: `${layoutDoEmail({
      titulo: m.titulo,
      corpo: [paragrafo(m.antes), blocoDeLink(LINK, m.rotulo), codigo, ...m.depois.map(paragrafo)]
        .filter(Boolean)
        .join("\n    "),
    })}\n`,
    texto: `${[
      m.titulo,
      m.antes,
      linhaDeLinkEmTexto(LINK, m.rotulo),
      m.comCodigo ? `Se o Brizu pediu um código, digite este: ${CODIGO}` : "",
      ...m.depois,
    ]
      .filter(Boolean)
      .join("\n\n")}\n`,
  };
}

export const MODELOS_DO_AUTH: ModeloDoAuth[] = [
  montar({
    tipo: "confirmation",
    arquivo: "confirmacao",
    assunto: "Confirme seu e-mail no Brizu",
    titulo: "Confirme seu e-mail",
    antes: "Uma conta no Brizu foi criada com este e-mail. Confirme para começar a usar.",
    rotulo: "Confirmar meu e-mail",
    depois: ["Se não foi você, ignore este e-mail: a conta não é ativada sem a confirmação."],
  }),
  montar({
    tipo: "invite",
    arquivo: "convite",
    assunto: "Você foi convidado para o Brizu",
    titulo: "Você recebeu um convite",
    antes: "Convidaram você para usar o Brizu com este e-mail.",
    rotulo: "Aceitar o convite",
    depois: ["Se você não esperava este convite, ignore este e-mail."],
  }),
  montar({
    tipo: "recovery",
    arquivo: "recuperar-senha",
    assunto: "Redefinir a senha do Brizu",
    titulo: "Redefinir a senha",
    antes: "Recebemos um pedido para redefinir a senha da sua conta no Brizu.",
    rotulo: "Escolher uma nova senha",
    depois: [
      "O link vale por pouco tempo e só uma vez.",
      "Se você não pediu, ignore este e-mail: sua senha continua a mesma.",
    ],
  }),
  // assunto e a frase "digite este:" são lidos pelo e2e das passkeys (scripts/e2e/smtp-de-teste.mjs)
  montar({
    tipo: "magic_link",
    arquivo: "link-magico",
    assunto: "Seu acesso ao Brizu",
    titulo: "Seu acesso ao Brizu",
    antes: "Recebemos um pedido para entrar na sua conta do Brizu.",
    rotulo: "Entrar no Brizu",
    comCodigo: true,
    depois: [
      "O link e o código valem por pouco tempo e só uma vez. Não repasse nenhum dos dois: quem tiver um deles entra na sua conta.",
      "Se não foi você, ignore este e-mail. Sua conta continua como estava.",
    ],
  }),
  montar({
    tipo: "email_change",
    arquivo: "trocar-email",
    assunto: "Confirme a troca de e-mail no Brizu",
    titulo: "Confirme a troca de e-mail",
    antes:
      "Pediram para trocar o e-mail da sua conta no Brizu de {{ .Email }} para {{ .NewEmail }}.",
    rotulo: "Confirmar o novo e-mail",
    depois: ["Se não foi você, ignore este e-mail e troque sua senha."],
  }),
];
