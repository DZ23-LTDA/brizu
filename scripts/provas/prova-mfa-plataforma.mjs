#!/usr/bin/env node
/**
 * Prova HTTP (REQ-TOTP-05) contra o app e o Supabase LOCAIS: a área /platform
 * exige o segundo fator NO SERVIDOR, e um super_admin consegue completá-lo.
 *
 * Com um super_admin TEMPORÁRIO (criado aqui, apagado no fim):
 *   1. entra com senha: a sessão é aal1 (claim `aal` do JWT);
 *   2. chama uma server function da plataforma (platformListErrorLogs) pela
 *      entrada HTTP real /_serverFn: recusada com "mfa_required";
 *   3. cadastra o TOTP, gera o código a partir do segredo (RFC 6238) e o
 *      confirma (challenge + verify): a sessão passa a aal2;
 *   4. a mesma server function, agora com a sessão aal2: aceita;
 *   5. um código errado não eleva a sessão.
 *
 * ATENÇÃO: a prova do chat da Sofia (passo da rota /api/sofia/chat) só vale com a chave
 * TELAS_INTERNAS_DA_SOFIA_LIBERADAS ligada (src/lib/sofia/sofia-telas-internas.ts). Com
 * ela desligada, até o I1 fechar, a rota responde 404 para todos e a prova do chat não
 * chega a conferir a recusa do papel.
 * Na rota da Sofia (/api/sofia/chat) pedindo o contexto platform_admin: com
 * aal1, 403 da regra do papel; com aal2, HTTP 200.
 * E uma conta SEM o papel, mesmo depois de completar o MFA (aal2), é recusada
 * com "Forbidden: super_admin only": o segundo fator não dá o papel.
 *
 * Só no ambiente local (recusa base que não seja localhost). Lê as chaves de
 * `.env.local` e nunca imprime chave, token, senha nem o segredo do TOTP.
 *
 * Uso (na raiz do Brizu, com o app em http://localhost:3100):
 *   node scripts/provas/prova-mfa-plataforma.mjs [--base http://localhost:3100]
 * Saída: 0 = tudo provado; 1 = alguma prova falhou; 2 = erro de preparo;
 * 3 = nada falhou, mas algo ficou "não provado" (ex.: a Sofia com aal2 cai em
 * 500 por falta de provedor de IA no ambiente local, depois da autorização).
 */
import fs from "node:fs";
import crypto from "node:crypto";

const i = process.argv.indexOf("--base");
const BASE = i > 0 ? process.argv[i + 1] : "http://localhost:3100";
let env;
try {
  env = Object.fromEntries(
    fs
      .readFileSync(".env.local", "utf8")
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => {
        const j = l.indexOf("=");
        return [
          l.slice(0, j),
          l
            .slice(j + 1)
            .trim()
            .replace(/^"|"$/g, ""),
        ];
      }),
  );
} catch {
  console.error("preparo falhou: rode na raiz do Brizu, com o .env.local do Supabase local");
  process.exit(2);
}
const SB = env.SUPABASE_URL;
const ANON = env.SUPABASE_PUBLISHABLE_KEY;
const SR = env.SUPABASE_SERVICE_ROLE_KEY;
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
if (!LOCAL.test(SB ?? "") || !LOCAL.test(BASE)) {
  console.error("recusado: só no ambiente local (Supabase e app em localhost)");
  process.exit(2);
}
if (!ANON || !SR) {
  console.error("preparo falhou: faltam as chaves do Supabase local em .env.local");
  process.exit(2);
}

const resultados = [];
const naoProvados = [];
const confere = (nome, ok, detalhe) => {
  resultados.push(ok);
  console.log(`${ok ? "PASSA" : "FALHA"}  ${nome}  (${detalhe})`);
};
const svc = { apikey: SR, Authorization: `Bearer ${SR}`, "content-type": "application/json" };
const aal = (token) =>
  JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).aal ?? "sem claim";

// ── TOTP (RFC 6238: HMAC-SHA1, 30 s, 6 dígitos) a partir do segredo base32 ───
function totp(segredoBase32, deslocamento = 0) {
  const alfabeto = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of segredoBase32.replace(/=+$/, "").toUpperCase()) {
    bits += alfabeto.indexOf(c).toString(2).padStart(5, "0");
  }
  const chave = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const passo = Math.floor(Date.now() / 1000 / 30) + deslocamento;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(passo));
  const h = crypto.createHmac("sha1", chave).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const n = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, "0");
}

// ── contas temporárias ─────────────────────────────────────────────────────────
const criadas = [];
async function criarConta(superAdmin) {
  const email = `mfa-prova-${crypto.randomBytes(5).toString("hex")}@exemplo.test`;
  const senha = crypto.randomBytes(18).toString("base64url");
  const r = await fetch(`${SB}/auth/v1/admin/users`, {
    method: "POST",
    headers: svc,
    body: JSON.stringify({ email, password: senha, email_confirm: true }),
  });
  const u = await r.json().catch(() => ({}));
  if (!u.id) throw new Error(`não criou a conta de teste (${r.status})`);
  criadas.push(u.id);
  if (superAdmin) {
    const p = await fetch(`${SB}/rest/v1/user_roles`, {
      method: "POST",
      headers: { ...svc, Prefer: "return=minimal" },
      body: JSON.stringify({ user_id: u.id, role: "super_admin" }),
    });
    if (p.status >= 300) throw new Error(`não deu o papel super_admin (${p.status})`);
  }
  const t = await fetch(`${SB}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password: senha }),
  }).then((x) => x.json());
  if (!t.access_token) throw new Error("não entrou com a conta de teste");
  return { id: u.id, token: t.access_token };
}

// cadastra o TOTP e devolve { fator, segredo }
async function cadastrarTotp(token) {
  const r = await fetch(`${SB}/auth/v1/factors`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ factor_type: "totp", friendly_name: `prova-${Date.now()}` }),
  });
  const f = await r.json().catch(() => ({}));
  if (!f.id || !f.totp?.secret) throw new Error(`não cadastrou o TOTP (${r.status})`);
  return { fator: f.id, segredo: f.totp.secret };
}
// challenge + verify; devolve o token novo (ou null se recusado)
async function verificar(token, fator, codigo) {
  const h = { apikey: ANON, Authorization: `Bearer ${token}`, "content-type": "application/json" };
  const c = await fetch(`${SB}/auth/v1/factors/${fator}/challenge`, { method: "POST", headers: h });
  const desafio = await c.json().catch(() => ({}));
  if (!desafio.id) throw new Error(`não abriu o desafio (${c.status})`);
  const v = await fetch(`${SB}/auth/v1/factors/${fator}/verify`, {
    method: "POST",
    headers: h,
    body: JSON.stringify({ challenge_id: desafio.id, code: codigo }),
  });
  const s = await v.json().catch(() => ({}));
  return v.status === 200 && s.access_token ? s.access_token : null;
}

// ── server function da plataforma pela entrada HTTP real /_serverFn ─────────
const INDEFINIDO = (n) => n?.t === 2 && n?.s === 1;
function decodificar(corpo) {
  let raiz;
  try {
    raiz = JSON.parse(corpo);
  } catch {
    return "inválida";
  }
  if (raiz?.t !== 10 || raiz?.p?.k?.join() !== "result,error,context") return "inválida";
  const [result, error] = raiz.p.v;
  if (INDEFINIDO(result) && error?.t === 25 && error?.s?.message?.t === 1) {
    return `erro: ${error.s.message.s}`;
  }
  if (INDEFINIDO(error) && result && !INDEFINIDO(result)) return "sucesso";
  return "inválida";
}
async function idDaFuncao() {
  const modulo = await (
    await fetch(`${BASE}/src/lib/plataforma/platform-errors.functions.ts`, {
      signal: AbortSignal.timeout(180_000),
    })
  ).text();
  return [...modulo.matchAll(/createClientRpc\("([^"]+)"/g)]
    .map((m) => m[1])
    .find((id) => Buffer.from(id, "base64url").toString().includes('"platformListErrorLogs_'));
}
async function chamarPlataforma(sfId, token) {
  const r = await fetch(`${BASE}/_serverFn/${sfId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-tsr-serverFn": "true",
      origin: BASE,
      "sec-fetch-site": "same-origin",
      authorization: `Bearer ${token}`,
    },
    // { data: {} } no formato seroval que o cliente do TanStack Start envia
    body: JSON.stringify({
      t: { t: 10, i: 0, p: { k: ["data"], v: [{ t: 10, i: 1, p: { k: [], v: [] }, o: 0 }] }, o: 0 },
      f: 127,
      m: [],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const corpo = await r.text();
  if (r.status >= 500) throw new Error(`a server function respondeu ${r.status}`);
  return r.status === 200 ? decodificar(corpo) : `status ${r.status}`;
}

// a rota da Sofia pedindo o contexto de plataforma: devolve o status e se a
// recusa foi a do papel (texto exato da rota)
async function chamarChatDePlataforma(token) {
  const r = await fetch(`${BASE}/api/sofia/chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: BASE,
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Resumo da plataforma" }],
      context: "platform_admin",
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const corpo = await r.text().catch(() => "");
  return {
    status: r.status,
    recusaDoPapel: r.status === 403 && corpo.includes("platform_admin requires super_admin"),
    // chat fechado até o I1 fechar (chave das telas internas desligada): não prova nada
    fechado: r.status === 404 && corpo.includes("Recurso indisponível"),
  };
}

let saida = 0;
try {
  const sfId = await idDaFuncao();
  if (!sfId) throw new Error("id da server function não encontrado no módulo servido");

  const admin = await criarConta(true);
  confere(
    "super_admin entra com senha: sessão aal1",
    aal(admin.token) === "aal1",
    aal(admin.token),
  );
  const semMfa = await chamarPlataforma(sfId, admin.token);
  confere(
    "server function da plataforma, super_admin SEM segundo fator",
    semMfa === "erro: mfa_required",
    semMfa,
  );

  const chatSemMfa = await chamarChatDePlataforma(admin.token);
  if (chatSemMfa.fechado) {
    naoProvados.push("Sofia sem segundo fator: o chat está fechado (chave desligada)");
    console.log("NÃO PROVADO  Sofia: super_admin SEM segundo fator  (chat fechado, HTTP 404)");
  } else {
    confere(
      "Sofia: contexto de plataforma, super_admin SEM segundo fator",
      chatSemMfa.recusaDoPapel,
      `HTTP ${chatSemMfa.status}`,
    );
  }

  const { fator, segredo } = await cadastrarTotp(admin.token);
  const errado = await verificar(
    admin.token,
    fator,
    totp(segredo) === "000000" ? "111111" : "000000",
  );
  confere("código errado não eleva a sessão", errado === null, errado ? "elevou" : "recusado");
  let aal2 = await verificar(admin.token, fator, totp(segredo));
  if (!aal2) aal2 = await verificar(admin.token, fator, totp(segredo, 1)); // virada dos 30 s
  confere(
    "super_admin completa o MFA (TOTP): sessão aal2",
    !!aal2 && aal(aal2) === "aal2",
    aal2 ? aal(aal2) : "não verificou",
  );
  const comMfa = aal2 ? await chamarPlataforma(sfId, aal2) : "sem sessão";
  confere(
    "server function da plataforma, super_admin COM segundo fator",
    comMfa === "sucesso",
    comMfa,
  );

  // Aceite só com HTTP 200 (a Sofia respondeu no contexto de plataforma). Sem
  // provedor de IA no ambiente local a rota cai DEPOIS da autorização com 500:
  // isso fica "não provado", nunca "passa"; qualquer outro status é falha.
  const chatComMfa = aal2
    ? await chamarChatDePlataforma(aal2)
    : { status: 0, recusaDoPapel: true, fechado: false };
  if (chatComMfa.fechado) {
    naoProvados.push("Sofia com aal2: o chat está fechado (chave desligada)");
    console.log("NÃO PROVADO  Sofia: super_admin COM segundo fator  (chat fechado, HTTP 404)");
  } else if (chatComMfa.status === 500) {
    naoProvados.push(
      "Sofia com aal2: HTTP 500 (sem provedor de IA neste ambiente); a autorização do contexto não foi observada",
    );
    console.log(
      "NÃO PROVADO  Sofia: contexto de plataforma, super_admin COM segundo fator  (HTTP 500)",
    );
  } else {
    confere(
      "Sofia: contexto de plataforma, super_admin COM segundo fator",
      chatComMfa.status === 200,
      `HTTP ${chatComMfa.status}`,
    );
  }

  const comum = await criarConta(false);
  const f2 = await cadastrarTotp(comum.token);
  const comumAal2 =
    (await verificar(comum.token, f2.fator, totp(f2.segredo))) ??
    (await verificar(comum.token, f2.fator, totp(f2.segredo, 1)));
  const semPapel = comumAal2 ? await chamarPlataforma(sfId, comumAal2) : "sem sessão";
  confere(
    "conta SEM o papel, mesmo com aal2: recusada",
    semPapel === "erro: Forbidden: super_admin only",
    semPapel,
  );
} catch (e) {
  console.error(`preparo falhou: ${e.message}`);
  saida = 2;
} finally {
  for (const id of criadas) {
    await fetch(`${SB}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: svc }).catch(
      () => {},
    );
  }
}
if (saida === 0) {
  const falhas = resultados.filter((ok) => !ok).length;
  console.log(`\n${resultados.length - falhas}/${resultados.length} provas passaram`);
  for (const n of naoProvados) console.log(`não provado: ${n}`);
  saida = falhas ? 1 : naoProvados.length ? 3 : 0;
}
process.exit(saida);
