#!/usr/bin/env node
/**
 * Teste HTTP ponta a ponta da autorização da API, contra o servidor REAL em
 * execução (pendência do lote C11c: os testes de unidade não chegam ao handler
 * passando pelo middleware). Só rotas de LEITURA — nada é gravado.
 *
 * Cadeia provada: requireApiAuth (sessão do Supabase) → assertShopMember/Owner
 * (vínculo com a loja) → handler. Para cada uma das 3 rotas de leitura:
 *   sem token → 401; token inválido → 401; dono de OUTRA loja → 403 (nos dois
 *   sentidos: NOVA na loja da DONA e DONA na loja da NOVA); dono da loja → 200.
 * MEMBRO (equipe, papel "professional", NÃO dono) da loja da DONA:
 *   billing/subscription e whatsapp (assertShopMember) → 200;
 *   payments/settings (assertShopOwner, só o dono principal) → 403;
 *   na loja da NOVA, da qual não é membro → 403 nas 3.
 * E uma server function de leitura (listConsumptionTemplates) pela entrada
 * /_serverFn: cross-site → 403; sem token e dono de outra loja → erro
 * serializado com a mensagem exata; dono → resultado com a lista de modelos;
 * MEMBRO "professional" → erro "forbidden" (a função exige can_manage_inventory,
 * que só aceita dono ou papel owner/admin/manager — conferido no preparo).
 * Escopo: gate de AUTORIZAÇÃO entre donos e entre membro × dono (isolamento por
 * loja e por papel). Não cobre rotas de escrita, nem os papéis admin, manager e
 * reception; o conteúdo da lista só é provado quando a loja tem modelos
 * cadastrados (sem eles, sai como "não provado").
 *
 * Só no ambiente local: recusa base que não seja localhost. Lê as contas de
 * teste de `../brizu-local/usuarios-teste.env` (DONA e NOVA, donas de lojas
 * diferentes; MEMBRO, equipe não dona da loja da DONA) e a chave pública do app
 * de `.env.local`; não imprime segredo.
 *
 * Uso (na raiz do Brizu, com o app em http://localhost:3100):
 *   node scripts/e2e/api-autorizacao.mjs [--base http://localhost:3100] [--so-autorizacao]
 *
 * Saída: 0 = tudo provado; 1 = alguma falha; 2 = erro de preparo do teste;
 * 3 = autorização ok, mas algum item ficou "não provado" (ex.: loja sem
 * modelos). Com --so-autorizacao, o "não provado" é aceito de forma explícita
 * e a saída é 0, com o resumo dizendo o que não foi provado.
 */
import fs from "node:fs";
import path from "node:path";

// Qualquer exceção (servidor parado, timeout, login recusado, JSON ou JWT
// inválido, PostgREST fora) é erro de PREPARO/ambiente: sai 2, nunca 1 (que é
// reservado a uma asserção HTTP que falhou). Só nome e mensagem, sem corpo.
const erroDePreparo = (e) => {
  const causa = e?.cause?.code ? ` (${e.cause.code})` : "";
  console.error(`preparo falhou: ${e?.name ?? "Erro"}: ${e?.message ?? e}${causa}`);
  // falha de autorização já vista não some atrás de um erro de ambiente posterior
  let vistas = 0;
  try {
    vistas = falhas;
  } catch {
    // erro antes de a contagem existir: nenhuma falha vista
  }
  if (vistas) {
    console.error(`${vistas} falha(s) de autorização já registradas antes do erro`);
    process.exit(1);
  }
  process.exit(2);
};
process.on("uncaughtException", erroDePreparo);
process.on("unhandledRejection", erroDePreparo);

const arg = process.argv.indexOf("--base");
const BASE = arg > 0 ? process.argv[arg + 1] : "http://localhost:3100";
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error("recusado: só roda contra localhost");
  process.exit(2);
}

function lerEnv(arquivo) {
  return Object.fromEntries(
    fs
      .readFileSync(arquivo, "utf8")
      .split(/\r?\n/)
      .filter((l) => /^[A-Z0-9_]+=/.test(l))
      .map((l) => [
        l.slice(0, l.indexOf("=")),
        l
          .slice(l.indexOf("=") + 1)
          .trim()
          .replace(/^(["'])(.*)\1$/, "$2"),
      ]),
  );
}

const app = lerEnv(".env.local");
const usuarios = lerEnv(path.resolve("..", "brizu-local", "usuarios-teste.env"));
const AUTH = (app.VITE_SUPABASE_URL ?? "").replace(/\/+$/, "") + "/auth/v1";
const CHAVE = app.VITE_SUPABASE_PUBLISHABLE_KEY;
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/auth\/v1$/.test(AUTH)) {
  console.error("recusado: o Supabase configurado não é local");
  process.exit(2);
}
// só os NOMES das variáveis ausentes são impressos, nunca os valores
const faltando = [
  ["VITE_SUPABASE_PUBLISHABLE_KEY", CHAVE],
  ...["DONA_EMAIL", "DONA_SENHA", "NOVA_EMAIL", "NOVA_SENHA", "MEMBRO_EMAIL", "MEMBRO_SENHA"].map(
    (n) => [n, usuarios[n]],
  ),
]
  .filter(([, v]) => !v)
  .map(([n]) => n);
if (faltando.length) {
  console.error(`preparo falhou: variáveis ausentes: ${faltando.join(", ")}`);
  process.exit(2);
}

async function entrar(email, senha) {
  const r = await fetch(`${AUTH}/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: CHAVE, "content-type": "application/json" },
    body: JSON.stringify({ email, password: senha }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`login falhou (${r.status})`);
  return (await r.json()).access_token;
}

async function lojasProprias(token) {
  // as lojas das quais a conta é dona (sub do JWT = owner_id), lidas pela RLS do PostgREST
  const sub = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub;
  const r = await fetch(
    `${AUTH.replace("/auth/v1", "")}/rest/v1/shops?select=id&owner_id=eq.${sub}&order=created_at.asc`,
    {
      headers: { apikey: CHAVE, authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!r.ok) throw new Error(`leitura da loja falhou (${r.status})`);
  const lojas = await r.json();
  if (!Array.isArray(lojas)) throw new Error("leitura da loja devolveu formato inesperado");
  return lojas;
}

async function minhaLoja(token) {
  const lojas = await lojasProprias(token);
  // exatamente uma loja por conta: com mais, a matriz não cobriria as outras
  return lojas.length === 1 ? lojas[0].id : null;
}

async function status(rota, token) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const r = await fetch(`${BASE}${rota}`, { headers, signal: AbortSignal.timeout(60_000) });
  await r.arrayBuffer();
  if (r.status >= 500)
    throw new Error(
      `servidor respondeu ${r.status} em ${rota.split("/").slice(0, 3).join("/")}/...`,
    );
  return r.status;
}

const dona = await entrar(usuarios.DONA_EMAIL, usuarios.DONA_SENHA);
const nova = await entrar(usuarios.NOVA_EMAIL, usuarios.NOVA_SENHA);
const lojaDona = await minhaLoja(dona);
const lojaNova = await minhaLoja(nova);
if (!lojaDona || !lojaNova || lojaDona === lojaNova) {
  console.error(
    "preparo falhou: cada conta de teste precisa ser dona de exatamente uma loja, e de lojas diferentes",
  );
  process.exit(2);
}

// MEMBRO: não é dono de loja nenhuma, é membro da loja da DONA e não da loja
// da NOVA, e o papel dele NÃO passa em can_manage_inventory (senão o esperado da
// server function seria outro). Tudo conferido pelo próprio token, via RPC.
const membro = await entrar(usuarios.MEMBRO_EMAIL, usuarios.MEMBRO_SENHA);
async function rpc(nome, args, token) {
  const r = await fetch(`${AUTH.replace("/auth/v1", "")}/rest/v1/rpc/${nome}`, {
    method: "POST",
    headers: {
      apikey: CHAVE,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`rpc ${nome} falhou (${r.status})`);
  return r.json();
}
{
  const subMembro = JSON.parse(Buffer.from(membro.split(".")[1], "base64url").toString()).sub;
  const membroDona = await rpc(
    "is_shop_member",
    { _shop_id: lojaDona, _user_id: subMembro },
    membro,
  );
  const membroNova = await rpc(
    "is_shop_member",
    { _shop_id: lojaNova, _user_id: subMembro },
    membro,
  );
  const donoDona = await rpc(
    "is_shop_primary_owner",
    { _shop_id: lojaDona, _user_id: subMembro },
    membro,
  );
  const gereEstoque = await rpc("can_manage_inventory", { _shop_id: lojaDona }, membro);
  // o papel tem de ser EXATAMENTE "professional" (o cenário pedido), com um único
  // vínculo, na loja da DONA: outro papel sem gestão (ex.: reception) daria a
  // mesma matriz e um verde falso para este caso
  const vr = await fetch(
    `${AUTH.replace("/auth/v1", "")}/rest/v1/shop_members?select=shop_id,role&user_id=eq.${subMembro}`,
    {
      headers: { apikey: CHAVE, authorization: `Bearer ${membro}` },
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!vr.ok) throw new Error(`leitura do vínculo do MEMBRO falhou (${vr.status})`);
  const vinculos = await vr.json();
  const papelOk =
    Array.isArray(vinculos) &&
    vinculos.length === 1 &&
    vinculos[0].shop_id === lojaDona &&
    vinculos[0].role === "professional";
  if (
    !papelOk ||
    // não dono de NENHUMA loja (zero, não "nenhuma ou várias")
    (await lojasProprias(membro)).length !== 0 ||
    membroDona !== true ||
    membroNova !== false ||
    donoDona !== false ||
    gereEstoque !== false
  ) {
    console.error(
      "preparo falhou: MEMBRO precisa ter um único vínculo, na loja da DONA, com papel exatamente professional (não dono, can_manage_inventory falso), e não ser membro da loja da NOVA",
    );
    process.exit(2);
  }
}

const rotas = (loja) => [
  `/api/shops/${loja}/billing/subscription`,
  `/api/shops/${loja}/payments/settings`,
  `/api/shops/${loja}/whatsapp`,
];

let falhas = 0;
const naoProvados = [];
const conferir = (nome, obtido, esperado) => {
  const ok = esperado.includes(obtido);
  if (!ok) falhas++;
  console.log(`${ok ? "ok  " : "FALHA"} ${nome}: ${obtido} (esperado ${esperado.join("/")})`);
};

// matriz simétrica: cada conta acessa a própria loja (200) e é barrada na da outra (403)
for (const [nomeLoja, loja, dono, intruso] of [
  ["DONA", lojaDona, dona, nova],
  ["NOVA", lojaNova, nova, dona],
]) {
  for (const rota of rotas(loja)) {
    const curta = `${rota.replace(loja, ":loja")} [loja da ${nomeLoja}]`;
    conferir(`${curta} sem token`, await status(rota, null), [401]);
    conferir(`${curta} token inválido`, await status(rota, "token.invalido.x"), [401]);
    conferir(`${curta} dono de outra loja`, await status(rota, intruso), [403]);
    conferir(`${curta} dono da loja`, await status(rota, dono), [200]);
  }
}

// MEMBRO (equipe não dona): a rota define o esperado pelo gate que usa.
// billing/subscription e whatsapp usam assertShopMember; payments/settings usa
// assertShopOwner (só o dono principal). Na loja da NOVA não é membro: 403.
const esperadoMembro = {
  "billing/subscription": 200,
  "payments/settings": 403,
  whatsapp: 200,
};
for (const [nomeLoja, loja, ehMembro] of [
  ["DONA", lojaDona, true],
  ["NOVA", lojaNova, false],
]) {
  for (const rota of rotas(loja)) {
    const chave = rota.split(`/api/shops/${loja}/`)[1];
    const esperado = ehMembro ? esperadoMembro[chave] : 403;
    if (esperado === undefined) {
      console.error(`preparo falhou: rota sem esperado para o MEMBRO: ${chave}`);
      process.exit(2);
    }
    conferir(
      `${rota.replace(loja, ":loja")} [loja da ${nomeLoja}] membro não dono`,
      await status(rota, membro),
      [esperado],
    );
  }
}

// Decodifica a resposta da server function pela estrutura seroval do TanStack
// Start (objeto {result, error, context}), sem casar texto: "erro" exige um nó
// $TSR/Error com mensagem string e result indefinido; "sucesso" exige error
// indefinido e result com a lista `templates`. Qualquer outra forma é "inválida".
const INDEFINIDO = (n) => n?.t === 2 && n?.s === 1;
function decodificar(corpo) {
  let raiz;
  try {
    raiz = JSON.parse(corpo);
  } catch {
    return { tipo: "inválida" };
  }
  const k = raiz?.p?.k;
  if (raiz?.t !== 10 || !Array.isArray(k) || k.join() !== "result,error,context") {
    return { tipo: "inválida" };
  }
  const [result, error] = raiz.p.v;
  if (
    INDEFINIDO(result) &&
    error?.t === 25 &&
    error?.c === "$TSR/Error" &&
    error?.s?.message?.t === 1 &&
    typeof error.s.message.s === "string"
  ) {
    return { tipo: "erro", mensagem: error.s.message.s };
  }
  // sucesso: result é exatamente {templates: [...]}, e cada item é um objeto
  // com `id` string (os ids são conferidos depois contra o PostgREST)
  const lista = result?.t === 10 && result.p?.k?.join() === "templates" ? result.p.v[0] : null;
  if (INDEFINIDO(error) && lista?.t === 9 && Array.isArray(lista.a)) {
    const ids = lista.a.map((item) => {
      const i = item?.t === 10 ? (item.p?.k ?? []).indexOf("id") : -1;
      return i >= 0 && item.p.v[i]?.t === 1 ? item.p.v[i].s : null;
    });
    if (ids.every((id) => typeof id === "string")) return { tipo: "sucesso", ids };
  }
  return { tipo: "inválida" };
}

// ── Server functions (createServerFn + requireSupabaseAuth), pela entrada HTTP
// real /_serverFn/<id>. O id é lido do próprio módulo que o servidor de
// desenvolvimento entrega ao navegador (createClientRpc("<id>")); a função usada
// é só de leitura (listConsumptionTemplates).
const modulo = await (
  await fetch(`${BASE}/src/lib/financeiro/consumption.functions.ts`, {
    signal: AbortSignal.timeout(180_000),
  })
).text();
const SF_ID = [...modulo.matchAll(/createClientRpc\("([^"]+)"/g)]
  .map((m) => m[1])
  .find((id) => Buffer.from(id, "base64url").toString().includes('"listConsumptionTemplates_'));
if (!SF_ID) {
  console.error("preparo falhou: id da server function não encontrado no módulo servido");
  process.exit(2);
}
{
  const chamar = async (token, mesmaOrigem = true) => {
    const headers = { "content-type": "application/json", "x-tsr-serverFn": "true" };
    if (mesmaOrigem) {
      headers.origin = BASE;
      headers["sec-fetch-site"] = "same-origin";
    } else {
      headers.origin = "https://site-de-ataque.example";
      headers["sec-fetch-site"] = "cross-site";
    }
    if (token) headers.authorization = `Bearer ${token}`;
    const r = await fetch(`${BASE}/_serverFn/${SF_ID}`, {
      method: "POST",
      headers,
      // formato seroval (toJSONAsync) que o cliente do TanStack Start envia
      body: JSON.stringify({
        t: {
          t: 10,
          i: 0,
          p: {
            k: ["data"],
            v: [{ t: 10, i: 1, p: { k: ["shopId"], v: [{ t: 1, s: lojaDona }] }, o: 0 }],
          },
          o: 0,
        },
        f: 127,
        m: [],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    const corpo = await r.text();
    if (r.status >= 500) throw new Error(`server function respondeu ${r.status}`);
    // página HTML, id inválido ou corpo não desserializado = falha do TESTE
    // (não é recusa da autorização)
    if (
      /Seroval Error/.test(corpo) ||
      /^\s*<!doctype html/i.test(corpo) ||
      /Invalid server function ID/.test(corpo)
    ) {
      throw new Error(`resposta ${r.status} não é da server function`);
    }
    // fora do 200, só um corpo curto de texto simples (ex.: "Forbidden" do
    // middleware de CSRF) entra no resumo; qualquer outro vira "corpo não textual"
    const curto = /^[A-Za-z ]{1,40}$/.test(corpo) ? corpo : "corpo não textual";
    const d = r.status === 200 ? decodificar(corpo) : { tipo: `status ${r.status}: ${curto}` };
    // depuração mostra só status e a forma decodificada, nunca o corpo
    if (process.env.E2E_DEBUG) console.log("   ->", r.status, d.tipo, d.mensagem ?? "");
    return {
      status: r.status,
      ids: d.ids,
      resumo: d.tipo === "erro" ? `erro: ${d.mensagem}` : d.tipo,
    };
  };
  // mesma chamada autenticada da dona, só que cross-site: a recusa tem de ser a
  // do middleware de CSRF (403 "Forbidden" em texto), antes de chegar ao handler
  const cross = await chamar(dona, false);
  conferir("serverFn cross-site (CSRF)", cross.resumo, ["status 403: Forbidden"]);
  const semToken = await chamar(null);
  conferir("serverFn sem token", semToken.resumo, [
    "erro: Unauthorized: No authorization header provided",
  ]);
  const outra = await chamar(nova);
  conferir("serverFn dono de outra loja", outra.resumo, ["erro: forbidden"]);
  const dono = await chamar(dona);
  conferir("serverFn dono da loja", dono.resumo, ["sucesso"]);
  // membro "professional": é da loja, mas can_manage_inventory é falso (conferido
  // no preparo) — a função recusa com a mesma mensagem do intruso
  const doMembro = await chamar(membro);
  conferir("serverFn membro não dono (sem papel de gestão)", doMembro.resumo, ["erro: forbidden"]);
  // os ids devolvidos são os mesmos que o PostgREST devolve para o mesmo token e
  // o mesmo filtro da função (loja, ativos): prova o conteúdo, inclusive lista vazia.
  // Sem modelos na loja a comparação seria vazia e não provaria nada: nesse caso
  // o item sai como "não provado" (aviso), sem contar como ok nem como falha.
  const rest = await fetch(
    `${AUTH.replace("/auth/v1", "")}/rest/v1/service_consumption_templates?select=id&shop_id=eq.${lojaDona}&active=eq.true`,
    {
      headers: { apikey: CHAVE, authorization: `Bearer ${dona}` },
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!rest.ok) {
    console.error(`preparo falhou: leitura dos modelos no PostgREST (${rest.status})`);
    process.exit(2);
  }
  const esperados = (await rest.json()).map((t) => t.id).sort();
  const obtidos = [...(dono.ids ?? [])].sort();
  if (esperados.length === 0) {
    naoProvados.push("conteúdo da serverFn (a loja não tem modelos)");
    console.log("NÃO PROVADO serverFn dono da loja: conteúdo (a loja não tem modelos)");
  } else {
    conferir(
      `serverFn dono da loja: ${obtidos.length} modelo(s) iguais aos do banco`,
      JSON.stringify(obtidos) === JSON.stringify(esperados) ? "iguais" : "diferentes",
      ["iguais"],
    );
  }
}

if (falhas) {
  console.log(`\n${falhas} falha(s)`);
  process.exit(1);
}
if (naoProvados.length) {
  const aceito = process.argv.includes("--so-autorizacao");
  console.log(
    `\napi-autorizacao: autorização ok; NÃO PROVADO: ${naoProvados.join("; ")}` +
      (aceito ? " (aceito por --so-autorizacao)" : ""),
  );
  process.exit(aceito ? 0 : 3);
}
console.log("\napi-autorizacao: tudo provado");
process.exit(0);
