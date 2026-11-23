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

const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1"].includes(host)) {
  throw new Error(`recusado: só roda contra Supabase local (recebi ${host})`);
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
  return r.status;
}

const atual = await fetch(`${url}/rest/v1/shops?owner_id=eq.${userId}&select=*`, {
  headers: { apikey: service, Authorization: `Bearer ${service}` },
}).then((r) => r.json());
assert.equal(atual.length, 1, "a dona de teste precisa ter exatamente 1 empresa");
const loja = atual[0];

const barradas = {
  plan: "business",
  plan_status: loja.plan_status === "active" ? "past_due" : "active",
  trial_ends_at: "2099-01-01T00:00:00Z",
  marketplace_premium: !loja.marketplace_premium,
  owner_id: "00000000-0000-4000-8000-000000000999",
  ai_plan: "enterprise",
  ai_monthly_limit: 999999,
  cashback_pct: 90,
  seo_indexable: !loja.seo_indexable,
  has_real_photos: !loja.has_real_photos,
  photo_status: "approved",
  needs_owner_review: !loja.needs_owner_review,
  active_whatsapp_provider: loja.active_whatsapp_provider === "meta" ? "evolution" : "meta",
  business_type: "salao",
};
const resultado = {};
for (const [coluna, valor] of Object.entries(barradas)) {
  const status = await patch(login.access_token, { [coluna]: valor });
  resultado[coluna] = status;
  assert.ok(status === 403 || status === 400, `dona alterou ${coluna} (HTTP ${status})`);
}

// o que a dona PODE alterar continua funcionando (valores atuais: não muda nada)
for (const coluna of ["name", "ramos", "marketplace_visible", "bookings_enabled"]) {
  const status = await patch(login.access_token, { [coluna]: loja[coluna] });
  resultado[coluna] = status;
  assert.equal(status, 204, `dona não conseguiu alterar ${coluna}`);
}

console.log(JSON.stringify({ status: "PASS", resultado }));
