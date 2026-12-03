// Testa, PELA API (como o navegador), o que a dona pode e não pode alterar em shops.
//
// Roda contra o Supabase LOCAL do Brizu (projects/brizu-local), nunca produção.
// Testes SQL com `psql -U postgres` não servem para isto: o gatilho
// guard_shop_privileged_columns libera a sessão direta postgres de propósito.
//
// Uso (Git Bash, a partir de projects/brizu):
//   set -a; . ../brizu-local/usuarios-teste.env; set +a
//   LOCAL_SUPABASE_URL=http://localhost:8100 \
//   LOCAL_ANON_KEY=$(grep ^ANON_KEY= ../brizu-local/supabase/.env | cut -d= -f2-) \
//   LOCAL_SERVICE_KEY=$(grep ^SERVICE_ROLE_KEY= ../brizu-local/supabase/.env | cut -d= -f2-) \
//   node scripts/local/testar-permissoes-shops.mjs
import assert from "node:assert/strict";

const url = process.env.LOCAL_SUPABASE_URL ?? "";
const anon = process.env.LOCAL_ANON_KEY ?? "";
const service = process.env.LOCAL_SERVICE_KEY ?? "";
const email = process.env.DONA_EMAIL ?? "";
const senha = process.env.DONA_SENHA ?? "";

const alvo = new URL(url);
if (!["http:", "https:"].includes(alvo.protocol)) throw new Error("recusado: protocolo");
if (!["localhost", "127.0.0.1", "[::1]"].includes(alvo.hostname)) {
  throw new Error(`recusado: só roda contra Supabase local (recebi ${alvo.hostname})`);
}
assert.ok(anon && service && email && senha, "faltam variáveis (veja o topo do arquivo)");

const login = await fetch(`${url}/auth/v1/token?grant_type=password`, {
  method: "POST",
  headers: { apikey: anon, "content-type": "application/json" },
  body: JSON.stringify({ email, password: senha }),
}).then((r) => r.json());
assert.ok(login.access_token, "login da dona falhou");
const userId = login.user.id;

async function patch(token, corpo) {
  const r = await fetch(`${url}/rest/v1/shops?owner_id=eq.${userId}`, {
    method: "PATCH",
    headers: {
      apikey: anon,
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(corpo),
  });
  const texto = await r.text();
  let corpoErro = {};
  try {
    corpoErro = texto ? JSON.parse(texto) : {};
  } catch {
    corpoErro = { message: texto };
  }
  return { status: r.status, code: corpoErro.code, message: corpoErro.message ?? "" };
}

async function lerLoja() {
  const linhas = await fetch(`${url}/rest/v1/shops?owner_id=eq.${userId}&select=*`, {
    headers: { apikey: service, Authorization: `Bearer ${service}` },
  }).then((r) => r.json());
  assert.equal(linhas.length, 1, "a dona de teste precisa ter exatamente 1 empresa");
  return linhas[0];
}

/** Valor garantidamente diferente do atual (senão o PATCH "passa" sem mudar nada). */
function diferente(atual, opcoes) {
  return opcoes.find((v) => JSON.stringify(v) !== JSON.stringify(atual));
}

const loja = await lerLoja();

// Barradas pelo gatilho guard_shop_privileged_columns: exige 42501 + a mensagem dele.
const doGatilho = {
  plan: diferente(loja.plan, ["business", "free"]),
  plan_status: diferente(loja.plan_status, ["past_due", "active"]),
  trial_ends_at: "2099-01-01T00:00:00+00:00",
  marketplace_premium: !loja.marketplace_premium,
  owner_id: "00000000-0000-4000-8000-000000000999",
  ai_plan: diferente(loja.ai_plan, ["enterprise", "free"]),
  ai_monthly_limit: diferente(loja.ai_monthly_limit, [999999, 1]),
  cashback_pct: diferente(Number(loja.cashback_pct), [90, 1]),
  seo_indexable: !loja.seo_indexable,
  has_real_photos: !loja.has_real_photos,
  photo_status: diferente(loja.photo_status, ["approved", "missing"]),
  needs_owner_review: !loja.needs_owner_review,
  active_whatsapp_provider: diferente(loja.active_whatsapp_provider, ["meta", "evolution"]),
};
const resultado = {};
for (const [coluna, valor] of Object.entries(doGatilho)) {
  const r = await patch(login.access_token, { [coluna]: valor });
  resultado[coluna] = `${r.status} ${r.code}`;
  assert.equal(r.status, 403, `${coluna}: esperado 403, veio ${r.status} ${r.message}`);
  assert.equal(r.code, "42501", `${coluna}: recusa não veio do gatilho (${r.code})`);
  assert.match(r.message, /coluna privilegiada de shops/, `${coluna}: outra recusa: ${r.message}`);
}

// Barrada pela constraint do motor (não pelo gatilho): 23514 shops_motor_brizu.
// Premissa: a loja de teste ainda não concluiu o onboarding (senão a trava de
// business_type pós-onboarding do gatilho responde antes, com 42501).
assert.equal(
  loja.onboarding_completed_at,
  null,
  "premissa: loja de teste sem onboarding concluído",
);
{
  const r = await patch(login.access_token, { business_type: "salao" });
  resultado.business_type = `${r.status} ${r.code}`;
  assert.equal(r.code, "23514", `business_type: esperado 23514, veio ${r.code} ${r.message}`);
  assert.match(r.message, /shops_motor_brizu/);
}

// Conclusão do onboarding: barrada pelo gatilho protect_barber_onboarding_completion.
{
  const r = await patch(login.access_token, {
    onboarding_completed_at: loja.onboarding_completed_at ? null : "2026-01-01T00:00:00+00:00",
  });
  resultado.onboarding_completed_at = `${r.status} ${r.code}`;
  assert.equal(r.code, "42501", `onboarding_completed_at: ${r.status} ${r.code} ${r.message}`);
  assert.match(r.message, /onboarding completion is server managed/);
}

// Nada mudou de fato no banco.
const depois = await lerLoja();
for (const coluna of [...Object.keys(doGatilho), "business_type", "onboarding_completed_at"]) {
  assert.deepEqual(depois[coluna], loja[coluna], `${coluna} mudou no banco!`);
}

// O que a dona PODE alterar: grava um valor DIFERENTE, confere no banco e restaura.
// (Com valor igual, ou com a RLS filtrando para 0 linhas, o PATCH também daria 204.)
const permitidas = {
  name: `${loja.name} (teste)`,
  ramos: loja.ramos?.[0] === "massagem" ? ["holistico"] : ["massagem"],
  marketplace_visible: !loja.marketplace_visible,
  bookings_enabled: !loja.bookings_enabled,
};
for (const [coluna, valor] of Object.entries(permitidas)) {
  const r = await patch(login.access_token, { [coluna]: valor });
  resultado[coluna] = `${r.status}`;
  assert.equal(r.status, 204, `dona não conseguiu alterar ${coluna}: ${r.message}`);
  const gravado = await lerLoja();
  assert.deepEqual(gravado[coluna], valor, `${coluna}: PATCH 204 mas o banco não mudou`);
  const volta = await patch(login.access_token, { [coluna]: loja[coluna] });
  assert.equal(volta.status, 204, `não restaurou ${coluna}`);
}
const restaurada = await lerLoja();
for (const coluna of Object.keys(permitidas)) {
  assert.deepEqual(restaurada[coluna], loja[coluna], `${coluna} não voltou ao original`);
}

console.log(JSON.stringify({ status: "PASS", resultado }));
