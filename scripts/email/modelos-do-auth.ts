/**
 * Fonte dos modelos de e-mail do Supabase Auth (confirmação, convite, senha,
 * link mágico com código, troca de e-mail, avisos de senha, telefone, e-mail e aplicativo autenticador), na mesma casca acessível dos demais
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
 * `{{ .X }}` é variável do Go (o Auth preenche e escapa). O Auth envia só HTML
 * (supabase/auth, internal/mailer/mailmeclient: SetBody("text/html")), por isso
 * não há versão em texto puro destes modelos.
 */
import { blocoDeLink, CORES_CLARAS, layoutDoEmail } from "../../src/lib/email/layout";

const LINK = "{{ .ConfirmationURL }}";
/**
 * Os dois links que abrem uma conta que já existe vão à nossa página, e só o toque da pessoa os usa: o endereço direto do Auth seria gasto
 * por um antivírus de e-mail, que tiraria os outros aparelhos da conta (roteiro 1.207). Depois do #, o link não vai a servidor nenhum.
 */
const LINK_DA_SENHA = "{{ .SiteURL }}/auth/senha-nova#{{ .TokenHash }}";
const LINK_DA_ENTRADA = "{{ .SiteURL }}/auth/entrar-pelo-link#{{ .TokenHash }}";
const CODIGO = "{{ .Token }}";

type ModeloDoAuth = {
  /** tipo no config.toml e no painel do Supabase */
  tipo:
    | "confirmation"
    | "invite"
    | "recovery"
    | "magic_link"
    | "email_change"
    | "password_changed"
    | "email_changed"
    | "phone_changed"
    | "identity_linked"
    | "mfa_factor_enrolled"
    | "mfa_factor_unenrolled";
  arquivo: string;
  assunto: string;
  html: string;
};

type Entrada = {
  tipo: ModeloDoAuth["tipo"];
  arquivo: string;
  assunto: string;
  titulo: string;
  antes: string;
  /** sem ele o e-mail é só um aviso, sem link: quem recebe abre o Brizu por conta própria */
  rotulo?: string;
  /** sem ele, o endereço do próprio Auth, que confirma ao abrir */
  link?: string;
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
      corpo: [
        paragrafo(m.antes),
        m.rotulo ? blocoDeLink(m.link ?? LINK, m.rotulo) : "",
        codigo,
        ...m.depois.map(paragrafo),
      ]
        .filter(Boolean)
        .join("\n    "),
    })}\n`,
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
    link: LINK_DA_SENHA,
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
    link: LINK_DA_ENTRADA,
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
  // avisos: saem para o e-mail da conta mesmo quando a troca foi feita direto no Auth (roteiro 0.6a)
  montar({
    tipo: "password_changed",
    arquivo: "senha-alterada",
    assunto: "A senha do Brizu foi alterada",
    titulo: "Sua senha foi alterada",
    antes: "A senha da sua conta no Brizu acabou de ser alterada.",
    depois: [
      "Se foi você, não precisa fazer nada.",
      "Se não foi você, abra o Brizu agora, use “Esqueci minha senha” na tela de entrada e crie uma nova: isso tira da conta, em até 10 minutos, quem estiver nela. Depois, em Perfil, confira o telefone e as chaves de acesso da conta.",
    ],
  }),
  montar({
    tipo: "phone_changed",
    arquivo: "telefone-alterado",
    assunto: "O telefone da sua conta no Brizu foi alterado",
    titulo: "Seu telefone foi alterado",
    antes:
      "O telefone da sua conta no Brizu acabou de ser alterado. Com ele é possível entrar na conta.",
    depois: [
      "Se foi você, não precisa fazer nada.",
      "Se não foi você, abra o Brizu agora, use “Esqueci minha senha” na tela de entrada e crie uma nova: isso tira da conta, em até 10 minutos, quem estiver nela. Depois, em Perfil, volte o telefone para o seu e confira as chaves de acesso da conta.",
    ],
  }),
  // vai para o endereço ANTIGO (GoTrue v2.197.0, EmailChangedNotificationMail); por ele a conta já não se recupera
  montar({
    tipo: "email_changed",
    arquivo: "email-alterado",
    assunto: "O e-mail da sua conta no Brizu foi alterado",
    titulo: "Seu e-mail foi alterado",
    antes:
      "A conta do Brizu que usava este e-mail passou a usar outro. Por este endereço não é mais possível entrar.",
    depois: [
      "Se foi você, não precisa fazer nada.",
      "Se não foi você, abra o Brizu agora e escreva para a gente na página Contato, com este e-mail como prova.",
    ],
  }),
  montar({
    tipo: "identity_linked",
    arquivo: "login-ligado",
    assunto: "Um novo login foi ligado à sua conta do Brizu",
    titulo: "Um novo login foi ligado à sua conta",
    antes: "Agora dá para entrar na sua conta do Brizu com outro login, como o do Google.",
    depois: [
      "Se foi você, não precisa fazer nada.",
      "Se não foi você, abra o Brizu agora, use “Esqueci minha senha” na tela de entrada e crie uma nova: isso tira da conta, em até 10 minutos, quem estiver nela. Depois, escreva para a gente na página Contato para desligar esse login.",
    ],
  }),
  montar({
    tipo: "mfa_factor_enrolled",
    arquivo: "aplicativo-ligado",
    assunto: "Aplicativo autenticador ligado na sua conta do Brizu",
    titulo: "Aplicativo autenticador ligado",
    antes:
      "A sua conta do Brizu agora pede o código de um aplicativo autenticador em toda entrada.",
    depois: [
      "Se foi você, guarde os códigos de recuperação que aparecem no perfil.",
      "Se não foi você, abra o Brizu agora, use “Esqueci minha senha” na tela de entrada e crie uma nova: isso tira da conta, em até 10 minutos, quem estiver nela. Se a conta pedir um código que você não tem, escreva para a gente na página Contato.",
    ],
  }),
  montar({
    tipo: "mfa_factor_unenrolled",
    arquivo: "aplicativo-desligado",
    assunto: "Aplicativo autenticador desligado na sua conta do Brizu",
    titulo: "Aplicativo autenticador desligado",
    antes: "A sua conta do Brizu não pede mais o código do aplicativo autenticador para entrar.",
    depois: [
      "Se foi você, não precisa fazer nada.",
      "Se não foi você, abra o Brizu agora, use “Esqueci minha senha” na tela de entrada e crie uma nova: isso tira da conta, em até 10 minutos, quem estiver nela. Depois, em Perfil, ligue o segundo fator de novo.",
    ],
  }),
];
