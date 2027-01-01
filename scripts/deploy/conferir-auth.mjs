#!/usr/bin/env node
/**
 * Pré-checagem do deploy (SOMENTE LEITURA): a confirmação automática do
 * Supabase Auth tem de estar DESLIGADA em produção, para e-mail e telefone.
 *
 * Por quê (migração 20261124002130): a mitigação do pré-sequestro só atua
 * quando a conta é confirmada por um código/link enviado. Com a confirmação
 * automática ligada, quem cadastra o e-mail/telefone de outra pessoa com uma
 * senha própria já sai com a conta confirmada; a dona do canal que entra depois
 * por código faz login, não confirmação, e usa uma conta cuja senha o outro
 * conhece. Ver docs/deploy/roteiro-de-deploy.md (0.6).
 *
 * E o SSO corporativo (SAML) tem de estar DESLIGADO (R20): o Brizu não o usa e
 * a regra "conta de SSO nunca é alvo da ligação" (is_sso_user) só está provada
 * na suíte SQL, sem prova pelo GoTrue real. Ligar o SAML exige antes o lote do
 * R20 (IdP de teste e prova no GoTrue).
 *
 * Lê só GET /auth/v1/settings com a chave PÚBLICA (nunca imprime a chave):
 *   SUPABASE_URL=https://<projeto>.supabase.co SUPABASE_PUBLISHABLE_KEY=... \
 *     node scripts/deploy/conferir-auth.mjs
 * Com --captcha (roteiro 0.6c, com o app novo no ar) prova também o captcha: tenta um login com um e-mail que
 * não existe e sem o token do captcha. Ligado, o Auth recusa com captcha_failed antes de olhar a senha.
 * O que o Auth não mostra a ninguém de fora sai como NÃO PROVADO: conferir no painel.
 * Saída 0 = ok; 1 = BLOQUEADOR (confirmação automática ligada, SAML ligado ou
 * saml_enabled ausente, sem prova de que o SAML está desligado); 2 = não
 * conseguiu ler as configurações.
 */
import { pathToFileURL } from "node:url";

/** Os problemas das configurações do Auth para o deploy (lista vazia = ok). */
export function problemasDoAuth(configuracoes) {
  const problemas = [];
  if (!configuracoes || typeof configuracoes !== "object") {
    return ["resposta de /auth/v1/settings sem as configurações"];
  }
  // só `false` explícito passa: campo ausente ou outro valor não prova nada
  if (configuracoes.mailer_autoconfirm !== false) {
    problemas.push("confirmação automática de e-mail ligada (mailer_autoconfirm)");
  }
  if (configuracoes.phone_autoconfirm !== false) {
    problemas.push("confirmação automática de telefone ligada (phone_autoconfirm)");
  }
  // o mesmo para o SAML: ausente também bloqueia (não prova que está desligado)
  if (configuracoes.saml_enabled === true) {
    problemas.push(
      "SSO SAML ligado sem prova no GoTrue real (saml_enabled; R20): desligue o SAML; religar exige antes o lote do R20 e uma versão nova deste script",
    );
  } else if (configuracoes.saml_enabled !== false) {
    problemas.push(
      "a resposta não traz saml_enabled igual a false: não dá para provar que o SSO SAML está desligado (R20)",
    );
  }
  // a chave de acesso é a do Brizu. A nativa do Auth abriria outra porta, fora das travas do segundo fator (1.202)
  if (configuracoes.passkeys_enabled !== false) {
    problemas.push(
      "chaves de acesso do próprio Auth ligadas, ou sem prova de que estão desligadas (passkeys_enabled)",
    );
  }
  return problemas;
}

/**
 * O captcha está ligado? `resposta` = corpo do login sem token. Só a recusa por captcha prova que sim, e só a
 * recusa pela senha prova que não; o resto (limite de pedidos, Auth fora) lança: não prova nada.
 */
export function problemaDoCaptcha(resposta) {
  const codigo = resposta?.error_code;
  if (codigo === "captcha_failed") return null;
  if (codigo === "invalid_credentials") {
    return "o Auth aceitou uma tentativa de login sem captcha (Authentication > Bot and Abuse Protection)";
  }
  throw new Error(`resposta que não prova nada: ${codigo ?? "sem error_code"}`);
}

const SO_NO_PAINEL = [
  "proteção de senha vazada (Leaked password protection, plano Pro ou maior)",
  "troca de senha segura (Secure password change ligado; Require current password ligado)",
  "troca de e-mail confirmada nas duas caixas (Secure email change ligado)",
  "vínculo manual de identidades (Allow manual linking) desligado",
  "tamanho mínimo da senha 8 (Minimum password length)",
  "modelos Reset password e Magic Link colados de supabase/templates, sem {{ .ConfirmationURL }} (BLOQUEADOR, roteiro 1.207)",
  "SMTP próprio, com o remetente do domínio do Brizu",
  "validade do código por SMS de 600 s (0.6b)",
  "limites por hora de SMS e de e-mails do projeto (0.6b)",
  "gancho de e-mail ligado, e o limite de e-mails em 30000 só com ele (1.317)",
];

async function principal() {
  const url = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
  const chave = process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
  if (!url || !chave) {
    console.error("defina SUPABASE_URL e SUPABASE_PUBLISHABLE_KEY (a chave pública)");
    return 2;
  }
  let configuracoes;
  try {
    const resposta = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: chave } });
    if (!resposta.ok) {
      console.error(`GET /auth/v1/settings respondeu ${resposta.status}`);
      return 2;
    }
    configuracoes = await resposta.json();
  } catch (erro) {
    console.error(`não consegui ler /auth/v1/settings: ${erro.message}`);
    return 2;
  }
  const problemas = problemasDoAuth(configuracoes);
  const comCaptcha = process.argv.includes("--captcha");
  if (comCaptcha) {
    try {
      const resposta = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: chave, "Content-Type": "application/json" },
        body: JSON.stringify({ email: "conferencia@brizu.invalid", password: "conferencia" }),
      });
      const problema = problemaDoCaptcha(await resposta.json());
      if (problema) problemas.push(problema);
    } catch (erro) {
      console.error(`não consegui conferir o captcha: ${erro.message}`);
      return 2;
    }
  }
  console.log("NÃO PROVADO, conferir no painel do Supabase:\n- " + SO_NO_PAINEL.join("\n- "));
  if (problemas.length) {
    console.error("BLOQUEADOR:\n- " + problemas.join("\n- "));
    return 1;
  }
  console.log("ok: confirmação automática desligada; SAML e chaves de acesso do Auth desligados");
  if (comCaptcha) console.log("ok: captcha ligado no Auth");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await principal());
}
