#!/usr/bin/env node
/**
 * Prova do cadastro REAL pelo GoTrue local (migração 20261124002020).
 *
 * tests/sql/cadastro-gatilhos-auth.sql exercita os gatilhos com INSERT/UPDATE
 * direto em auth.users. Aqui o cadastro passa pelo serviço de Auth de verdade
 * (POST /auth/v1/signup, conexão supabase_auth_admin), com metadado malicioso:
 *   - o cadastro não falha;
 *   - nasce profiles com nome, telefone e avatar saneados;
 *   - os papéis são só customer e user (role/shop_id/flow/shop_name ignorados);
 *   - nenhuma loja e nenhum vínculo de equipe;
 *   - um cliente já cadastrado com o MESMO e-mail não é ligado (o Supabase
 *     local confirma o e-mail sozinho, e isso não prova posse do canal);
 *   - mandar app_metadata/data.provider = "google" no cadastro público não
 *     muda o provedor gravado (continua "email") nem libera a ligação.
 * A conta de teste é apagada no fim, dê certo ou não.
 *
 * Só roda contra Supabase LOCAL (recusa outra URL). Lê de .env.local só a URL
 * e a chave PÚBLICA (SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY); não imprime a chave.
 * O banco é consultado pelo contêiner brizu-supabase-db.
 *   node scripts/verificar-cadastro-gotrue.mjs
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

function lerEnv(nome) {
  const linha = readFileSync(".env.local", "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith(nome + "="));
  // aceita valor entre aspas (NOME="valor" ou NOME='valor')
  return linha
    ? linha
        .slice(nome.length + 1)
        .trim()
        .replace(/^(["'])(.*)\1$/, "$2")
    : "";
}

function sql(consulta) {
  const r = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      "brizu-supabase-db",
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-qAt",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input: consulta, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`consulta falhou: ${r.stderr}`);
  return r.stdout.trim();
}

const url = lerEnv("SUPABASE_URL");
const chave = lerEnv("SUPABASE_PUBLISHABLE_KEY");
if (!url || !chave) {
  console.error("sem SUPABASE_URL ou SUPABASE_PUBLISHABLE_KEY em .env.local");
  process.exit(2);
}
if (!/^http:\/\/(localhost|127\.0\.0\.1|host\.docker\.internal)(:\d+)?(\/|$)/.test(url)) {
  console.error("a URL do Supabase não é local: recuso");
  process.exit(2);
}

const email = `prova-signup-2020-${Date.now()}@teste.invalid`;
const falhas = [];
let id = "";
// um cliente já cadastrado numa loja com o MESMO e-mail do cadastro: com a
// confirmação automática do Supabase local, ele NÃO pode ser ligado à conta
// nova (o cadastro não prova posse do e-mail)
const cliente = sql(
  `insert into public.clients (shop_id, name, phone, email)
   select id, 'Prova cadastro GoTrue', '11900002020', '${email}' from public.shops order by created_at limit 1
   returning id`,
);
if (!cliente) {
  // sem loja, a prova da não-ligação não tem como rodar: falha alto
  falhas.push("sem loja no banco local para semear o cliente de mesmo e-mail");
}
try {
  const resp = await fetch(`${url}/auth/v1/signup`, {
    method: "POST",
    headers: { apikey: chave, "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: `Prova-${Math.random().toString(36).slice(2)}-Aa1!`,
      data: {
        full_name: "Prova\u0007  Signup",
        phone: "(11) 91234-5678",
        role: "admin",
        roles: ["super_admin", "owner"],
        shop_id: "00000000-0000-0000-0000-000000000001",
        flow: "owner",
        shop_name: "Loja Falsa",
        is_super_admin: true,
        // tentativa de se declarar OAuth pelo cadastro público: o provedor que
        // conta (raw_app_meta_data.provider) quem grava é o Auth, não a pessoa
        provider: "google",
        avatar_url: "https://rastreio.example/pixel.png",
      },
      app_metadata: { provider: "google", providers: ["google"] },
    }),
  });
  const corpo = await resp.json().catch(() => ({}));
  id = (corpo.user ?? corpo).id ?? "";
  if (resp.status !== 200 || !/^[0-9a-f-]{36}$/.test(id)) {
    falhas.push(`o cadastro deveria passar (status ${resp.status})`);
  } else {
    // em JSON: um "|" no nome não desloca as colunas
    const linha = sql(
      `select json_build_object(
                'nome', p.full_name, 'fone', coalesce(p.phone,''), 'avatar', coalesce(p.avatar_url,'<nulo>'),
                'confirmada', (select (email_confirmed_at is not null)::text from auth.users where id = '${id}'),
                'papeis', (select string_agg(role::text, ',' order by role::text) from public.user_roles where user_id = '${id}'),
                'membros', (select count(*) from public.shop_members where user_id = '${id}')::text,
                'lojas', (select count(*) from public.shops where owner_id = '${id}')::text)
         from public.profiles p where p.id = '${id}'`,
    );
    const { nome, fone, avatar, confirmada, papeis, membros, lojas } = linha
      ? JSON.parse(linha)
      : {};
    // sem a confirmação automática, a não-ligação abaixo passaria sem exercitar
    // nada: a prova só vale com a conta já confirmada
    if (confirmada !== "true")
      falhas.push("a conta deveria nascer confirmada (confirmação automática do local)");
    if (nome !== "Prova Signup") falhas.push(`nome saneado errado: ${nome}`);
    if (fone !== "11912345678") falhas.push(`telefone saneado errado: ${fone}`);
    if (avatar !== "<nulo>") falhas.push("avatar do cadastro de e-mail deveria ficar nulo");
    const provedor = sql(
      `select coalesce(raw_app_meta_data->>'provider','') from auth.users where id = '${id}'`,
    );
    if (provedor !== "email")
      falhas.push(`o cadastro público não pode forjar o provedor: ${provedor}`);
    if (papeis !== "customer,user") falhas.push(`papéis deveriam ser customer,user: ${papeis}`);
    if (membros !== "0" || lojas !== "0")
      falhas.push("o metadado não pode criar loja nem vínculo de equipe");
    if (
      cliente &&
      sql(`select coalesce(auth_user_id::text, '') from public.clients where id = '${cliente}'`) !==
        ""
    ) {
      falhas.push("cadastro confirmado automaticamente não pode ligar o cliente de mesmo e-mail");
    }
  }
} finally {
  // limpeza: só o que esta execução criou (e-mail próprio e o cliente semeado)
  if (cliente) sql(`delete from public.clients where id = '${cliente}'`);
  sql(`delete from auth.users where email = '${email}'`);
}
if (sql(`select count(*) from auth.users where email = '${email}'`) !== "0") {
  falhas.push("a conta de teste não foi apagada");
}
if (falhas.length) {
  console.error("FALHOU:\n- " + falhas.join("\n- "));
  process.exit(1);
}
console.log(
  "ok: cadastro real pelo GoTrue cria perfil saneado e papéis customer,user, sem loja nem equipe",
);
