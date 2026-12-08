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
 * conhece. Ver BRIZU-DESEMBARACO.md e docs/deploy/roteiro-de-deploy.md (0.6).
 *
 * Lê só GET /auth/v1/settings com a chave PÚBLICA (nunca imprime a chave):
 *   SUPABASE_URL=https://<projeto>.supabase.co SUPABASE_PUBLISHABLE_KEY=... \
 *     node scripts/deploy/conferir-auth.mjs
 * Saída 0 = ok; 1 = confirmação automática ligada (BLOQUEADOR); 2 = não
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
  return problemas;
}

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
  if (problemas.length) {
    console.error("BLOQUEADOR:\n- " + problemas.join("\n- "));
    return 1;
  }
  console.log("ok: confirmação automática desligada para e-mail e telefone");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await principal());
}
