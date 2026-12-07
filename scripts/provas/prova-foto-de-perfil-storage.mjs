// Prova HTTP (API do Storage e PostgREST locais) da foto de perfil, migração
// 20261124002010: o que a prova SQL (tests/sql/foto-de-perfil.sql) não alcança.
//   1-3. escrita, troca, remoção e leitura direta pelo Storage, como cada papel;
//   4.   profiles: o upsert do servidor só toca a foto; ninguém marca direto;
//   5.   reserva com pedidos REAIS simultâneos;
//   6.   o caminho da server fn inteiro COMO service_role pela API: reserva,
//        envio para a pasta pública, prorrogação, marca, URL pública, remoção
//        pelo Storage, desmarca, liberação e o registro/baixa da limpeza.
// Só fala com o Supabase LOCAL (recusa outro host); lê as chaves do .env.local
// da raiz do projeto e nunca imprime chave nem token. Cria contas de teste com
// e-mail @exemplo.test e apaga tudo no fim. Saída 0 = todas passaram.
//   node scripts/provas/prova-foto-de-perfil-storage.mjs
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const lerEnv = (f) =>
  Object.fromEntries(
    fs
      .readFileSync(f, "utf8")
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => {
        const i = l.indexOf("=");
        return [
          l.slice(0, i),
          l
            .slice(i + 1)
            .trim()
            .replace(/^"|"$/g, ""),
        ];
      }),
  );
const app = lerEnv(`${RAIZ}.env.local`);
const URL_ = app.SUPABASE_URL;
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(URL_))
  throw new Error("não é o Supabase local");
const ANON = app.SUPABASE_PUBLISHABLE_KEY;
const SR = app.SUPABASE_SERVICE_ROLE_KEY;
const WEBP = fs.readFileSync(`${RAIZ}tests/fixtures/foto-de-perfil-512.webp`);

const resultados = [];
const confere = (nome, ok, detalhe) => {
  resultados.push({ nome, ok, detalhe });
  console.log(`${ok ? "PASSA" : "FALHA"}  ${nome}  (${detalhe})`);
};

const svc = { apikey: SR, Authorization: `Bearer ${SR}` };
async function criarUsuario() {
  const email = `foto-prova-${crypto.randomBytes(5).toString("hex")}@exemplo.test`;
  const senha = crypto.randomBytes(18).toString("base64url");
  // o auth local às vezes estoura 10 s quando o banco está carregado: tenta de novo
  let u = {};
  let status = 0;
  for (let i = 0; i < 8 && !u.id; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 15000));
    const r = await fetch(`${URL_}/auth/v1/admin/users`, {
      method: "POST",
      headers: { ...svc, "content-type": "application/json" },
      body: JSON.stringify({ email, password: senha, email_confirm: true }),
    }).catch(() => null);
    status = r?.status ?? 0;
    u = r ? await r.json().catch(() => ({})) : {};
  }
  if (!u.id) throw new Error("não criou usuário: " + status);
  const t = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password: senha }),
  }).then((x) => x.json());
  if (!t.access_token) throw new Error("não entrou");
  return { id: u.id, token: t.access_token };
}
const apagarUsuario = (id) =>
  fetch(`${URL_}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: svc });

const cab = (token) => ({ apikey: ANON, Authorization: `Bearer ${token ?? ANON}` });
const subir = (token, bucket, caminho, metodo = "POST") =>
  fetch(`${URL_}/storage/v1/object/${bucket}/${caminho}`, {
    method: metodo,
    headers: { ...cab(token), "content-type": "image/webp", "x-upsert": "true" },
    body: WEBP,
  });
const existe = async (bucket, caminho) => {
  const r = await fetch(`${URL_}/storage/v1/object/${bucket}/${caminho}`, { headers: svc });
  await r.arrayBuffer();
  return r.status === 200;
};
const assinar = (token, bucket, caminho) =>
  fetch(`${URL_}/storage/v1/object/sign/${bucket}/${caminho}`, {
    method: "POST",
    headers: { ...cab(token), "content-type": "application/json" },
    body: JSON.stringify({ expiresIn: 300 }),
  });

let caminhoDoFluxo = null;
// criadas DENTRO do try: se a segunda falhar, o finally apaga a primeira
let A = null;
let B = null;
try {
  A = await criarUsuario();
  B = await criarUsuario();
  const fa = `${A.id}/foto.webp`;
  const fb = `${B.id}/foto.webp`;

  // 1. escrita direta recusada (nenhuma política de escrita, D2)
  for (const [nome, token, bucket, caminho] of [
    ["dono grava a própria foto de cliente direto", A.token, "fotos-clientes", fa],
    ["dono grava a própria foto de profissional direto", A.token, "fotos-profissionais", fa],
    ["outro usuário grava na pasta do dono", B.token, "fotos-clientes", fa],
    [
      "outro usuário grava foto de profissional na pasta do dono",
      B.token,
      "fotos-profissionais",
      fa,
    ],
    ["anon grava foto de cliente", null, "fotos-clientes", fa],
    ["anon grava foto de profissional", null, "fotos-profissionais", fa],
  ]) {
    const r = await subir(token, bucket, caminho);
    const corpo = await r.text();
    confere(
      `recusa: ${nome}`,
      r.status >= 400 && !(await existe(bucket, caminho)),
      `HTTP ${r.status} ${corpo.slice(0, 60)}`,
    );
  }

  // o servidor (service role) grava as fotos de A e de B
  for (const [b, c] of [
    ["fotos-clientes", fa],
    ["fotos-profissionais", fa],
    ["fotos-clientes", fb],
  ]) {
    const r = await subir(SR, b, c);
    await r.text();
    if (r.status !== 200) throw new Error(`service role não gravou ${b}: ${r.status}`);
  }

  // 2. trocar (PUT) e apagar direto também recusados
  {
    const r = await subir(A.token, "fotos-clientes", fa, "PUT");
    await r.text();
    confere("recusa: dono troca (PUT) a própria foto direto", r.status >= 400, `HTTP ${r.status}`);
  }
  for (const [nome, token] of [
    ["dono", A.token],
    ["outro usuário", B.token],
    ["anon", null],
  ]) {
    const r = await fetch(`${URL_}/storage/v1/object/fotos-clientes`, {
      method: "DELETE",
      headers: { ...cab(token), "content-type": "application/json" },
      body: JSON.stringify({ prefixes: [fa] }),
    });
    await r.text();
    confere(
      `recusa: ${nome} apaga a foto de cliente direto`,
      await existe("fotos-clientes", fa),
      `HTTP ${r.status}, arquivo continua`,
    );
  }

  // 3. leitura da foto de cliente: só URL assinada, só quem pode
  {
    const r = await assinar(A.token, "fotos-clientes", fa);
    const j = await r.json();
    const url = j.signedURL ?? j.signedUrl;
    let baixou = false;
    if (url) {
      const g = await fetch(`${URL_}/storage/v1${url}`);
      baixou = g.status === 200 && Buffer.from(await g.arrayBuffer()).equals(WEBP);
    }
    confere(
      "dono lê a própria foto de cliente por URL assinada",
      r.status === 200 && baixou,
      `HTTP ${r.status}, baixou=${baixou}`,
    );
  }
  for (const [nome, token] of [
    ["outro usuário (sem loja em comum)", B.token],
    ["anon", null],
  ]) {
    const r = await assinar(token, "fotos-clientes", fa);
    await r.text();
    confere(`recusa: ${nome} assina a foto de cliente`, r.status >= 400, `HTTP ${r.status}`);
  }
  {
    const r = await fetch(`${URL_}/storage/v1/object/public/fotos-clientes/${fa}`);
    await r.arrayBuffer();
    confere(
      "recusa: URL pública da foto de cliente (bucket privado)",
      r.status >= 400,
      `HTTP ${r.status}`,
    );
    const p = await fetch(`${URL_}/storage/v1/object/public/fotos-profissionais/${fa}`);
    await p.arrayBuffer();
    confere("foto de profissional sai pela URL pública", p.status === 200, `HTTP ${p.status}`);
  }

  // 4. profiles: o upsert do servidor só toca a coluna da foto; A não cria nem
  //    altera a linha de B; ninguém marca a própria foto direto pela API
  const rest = (token, caminho, metodo, corpo, extra = {}) =>
    fetch(`${URL_}/rest/v1/${caminho}`, {
      method: metodo,
      headers: {
        ...cab(token),
        "content-type": "application/json",
        Prefer: "return=representation",
        ...extra,
      },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  const linhaDe = async (id) =>
    (
      await rest(SR, `profiles?id=eq.${id}&select=id,full_name,phone,foto_cliente_em`, "GET").then(
        (r) => r.json(),
      )
    )[0] ?? null;
  {
    // linha de B já existente, com nome e telefone
    // a linha pode já existir (o gatilho de cadastro da 002020 cria ao nascer a
    // conta): upsert pelo servidor para pôr nome e telefone
    const pre = { Prefer: "resolution=merge-duplicates,return=representation" };
    await (
      await rest(
        SR,
        "profiles?on_conflict=id",
        "POST",
        { id: B.id, full_name: "Nome do B", phone: "61911112222" },
        pre,
      )
    ).text();
    await (
      await rest(SR, "profiles?on_conflict=id", "POST", { id: A.id, full_name: "Nome do A" }, pre)
    ).text();
    // o que a server fn faz (service role, id da sessão, só a coluna da foto)
    const em = new Date().toISOString();
    const r = await rest(
      SR,
      "profiles?on_conflict=id&select=id",
      "POST",
      { id: B.id, foto_cliente_em: em },
      {
        Prefer: "resolution=merge-duplicates,return=representation",
      },
    );
    await r.text();
    const b = await linhaDe(B.id);
    confere(
      "upsert do servidor só muda a foto (nome e telefone intactos)",
      [200, 201].includes(r.status) &&
        b.full_name === "Nome do B" &&
        b.phone === "61911112222" &&
        b.foto_cliente_em !== null,
      `HTTP ${r.status}, nome=${b.full_name === "Nome do B"}, telefone=${b.phone === "61911112222"}`,
    );
    const antes = JSON.stringify(b);
    // A tenta criar/alterar a linha de B (upsert e PATCH)
    const u = await rest(
      A.token,
      "profiles?on_conflict=id",
      "POST",
      { id: B.id, full_name: "invadido", foto_cliente_em: null },
      {
        Prefer: "resolution=merge-duplicates,return=representation",
      },
    );
    const p = await rest(A.token, `profiles?id=eq.${B.id}`, "PATCH", {
      full_name: "invadido",
      foto_cliente_em: null,
    });
    await u.text();
    const pc = await p.text();
    confere(
      "recusa: A altera a linha de B (upsert e PATCH)",
      JSON.stringify(await linhaDe(B.id)) === antes,
      `upsert HTTP ${u.status}, PATCH HTTP ${p.status} ${pc.slice(0, 30)}`,
    );
    // A tenta criar linha para um id que não existe em profiles (id de outro usuário)
    const C = await criarUsuario();
    // sem linha: A não cria; com linha (gatilho de cadastro): A não muda
    const antesC = JSON.stringify(await linhaDe(C.id));
    const c = await rest(A.token, "profiles", "POST", { id: C.id, full_name: "criado por A" });
    await c.text();
    const depoisC = await linhaDe(C.id);
    confere(
      "recusa: A cria (ou muda) a linha de outro usuário",
      c.status >= 400 &&
        JSON.stringify(depoisC) === antesC &&
        depoisC?.full_name !== "criado por A",
      `HTTP ${c.status}`,
    );
    await apagarUsuario(C.id);
    // A marca a própria foto direto (sem passar pela validação da server fn)
    const s = await rest(A.token, `profiles?id=eq.${A.id}`, "PATCH", {
      foto_cliente_em: new Date().toISOString(),
    });
    const sc = await s.text();
    confere(
      "recusa: A marca a própria foto direto pela API",
      s.status >= 400 && (await linhaDe(A.id)).foto_cliente_em === null,
      `HTTP ${s.status} ${sc.slice(0, 60)}`,
    );
  }

  // 5. reserva por usuário com pedidos REAIS simultâneos (decisão a): de 10
  //    pedidos ao mesmo tempo para a mesma conta, só 1 ganha; outra conta não
  //    é afetada; liberar com o token certo solta
  {
    const reservar = (id) =>
      rest(SR, "rpc/reservar_foto_de_perfil", "POST", { _user_id: id }).then((r) => r.json());
    const tokens = await Promise.all(Array.from({ length: 10 }, () => reservar(A.id)));
    const ganhos = tokens.filter((t) => typeof t === "string");
    const deB = await reservar(B.id);
    confere(
      "concorrência: 10 reservas simultâneas, só 1 ganha; a de outra conta não trava",
      ganhos.length === 1 && typeof deB === "string",
      `ganharam ${ganhos.length} de 10; outra conta: ${typeof deB === "string" ? "reservou" : "travou"}`,
    );
    await rest(SR, "rpc/liberar_foto_de_perfil", "POST", { _user_id: A.id, _reserva: ganhos[0] });
    const depois = await reservar(A.id);
    confere(
      "depois de liberar, a reserva volta a valer",
      typeof depois === "string",
      String(typeof depois),
    );
    const anon = await rest(null, "rpc/reservar_foto_de_perfil", "POST", { _user_id: A.id });
    const autent = await rest(A.token, "rpc/reservar_foto_de_perfil", "POST", { _user_id: A.id });
    await anon.text();
    await autent.text();
    confere(
      "recusa: anon e o próprio usuário chamam a reserva direto",
      anon.status >= 400 && autent.status >= 400,
      `anon HTTP ${anon.status}, usuário HTTP ${autent.status}`,
    );
  }

  // 6. o caminho da server fn inteiro, como service_role, pela API real
  {
    const rpc = (nome, args) =>
      rest(SR, `rpc/${nome}`, "POST", args).then(async (r) => ({
        status: r.status,
        corpo: await r.json().catch(() => null),
      }));
    // a seção 5 deixou uma reserva viva de A: libera (com o token dela) e reserva de novo
    const viva = (
      await rest(SR, `profiles?id=eq.${A.id}&select=foto_reserva`, "GET").then((r) => r.json())
    )[0]?.foto_reserva;
    if (viva) await rpc("liberar_foto_de_perfil", { _user_id: A.id, _reserva: viva });
    const res = await rpc("reservar_foto_de_perfil", { _user_id: A.id });
    const reserva = typeof res.corpo === "string" ? res.corpo : null;
    const pasta = (
      await rest(SR, `profiles?id=eq.${A.id}&select=foto_pasta_publica`, "GET").then((r) =>
        r.json(),
      )
    )[0]?.foto_pasta_publica;
    caminhoDoFluxo = `${pasta}/${crypto.randomBytes(16).toString("hex")}.webp`;
    const up = await subir(SR, "fotos-profissionais", caminhoDoFluxo);
    await up.text();
    const prorrogou = await rpc("prorrogar_foto_de_perfil", { _user_id: A.id, _reserva: reserva });
    const marcou = await rpc("marcar_foto_de_perfil", {
      _user_id: A.id,
      _reserva: reserva,
      _tipo: "profissional",
      _em: new Date().toISOString(),
      _caminho: caminhoDoFluxo,
    });
    const pub = await fetch(
      `${URL_}/storage/v1/object/public/fotos-profissionais/${caminhoDoFluxo}`,
    );
    const baixou = pub.status === 200 && Buffer.from(await pub.arrayBuffer()).equals(WEBP);
    const marcado = (
      await rest(SR, `profiles?id=eq.${A.id}&select=foto_profissional_caminho`, "GET").then((r) =>
        r.json(),
      )
    )[0]?.foto_profissional_caminho;
    confere(
      "service_role: reserva, envio na pasta pública, prorroga e marca",
      Boolean(reserva && pasta) &&
        up.status === 200 &&
        prorrogou.corpo === true &&
        marcou.corpo === true &&
        marcado === caminhoDoFluxo &&
        baixou,
      `reserva=${Boolean(reserva)}, envio HTTP ${up.status}, prorrogou=${prorrogou.corpo}, marcou=${marcou.corpo}, pública=${baixou}`,
    );
    const rm = await fetch(`${URL_}/storage/v1/object/fotos-profissionais`, {
      method: "DELETE",
      headers: { ...svc, "content-type": "application/json" },
      body: JSON.stringify({ prefixes: [caminhoDoFluxo] }),
    });
    await rm.text();
    const sumiu = !(await existe("fotos-profissionais", caminhoDoFluxo));
    const desmarcou = await rpc("marcar_foto_de_perfil", {
      _user_id: A.id,
      _reserva: reserva,
      _tipo: "profissional",
      _em: null,
      _caminho: null,
    });
    await rpc("liberar_foto_de_perfil", { _user_id: A.id, _reserva: reserva });
    const livre = await rpc("reservar_foto_de_perfil", { _user_id: A.id });
    if (typeof livre.corpo === "string")
      await rpc("liberar_foto_de_perfil", { _user_id: A.id, _reserva: livre.corpo });
    confere(
      "service_role: remove pelo Storage, desmarca e libera",
      rm.status === 200 && sumiu && desmarcou.corpo === true && typeof livre.corpo === "string",
      `remoção HTTP ${rm.status}, sumiu=${sumiu}, desmarcou=${desmarcou.corpo}, liberou=${typeof livre.corpo === "string"}`,
    );
    // conta mantida: registrar e cancelar. A lista só mostra contas já
    // excluídas; o registro recente é a trava (nenhuma troca começa) e,
    // cancelado, a reserva volta a valer.
    const reg = await rpc("registrar_limpeza_de_fotos", { _user_id: A.id });
    const listadaViva = await rpc("limpezas_de_fotos_pendentes", { _limite: 10, _somente: A.id });
    const travada = await rpc("reservar_foto_de_perfil", { _user_id: A.id });
    const cancelou = await rpc("baixar_limpeza_de_fotos", { _user_id: A.id, _feita: false });
    const destravada = await rpc("reservar_foto_de_perfil", { _user_id: A.id });
    if (typeof destravada.corpo === "string")
      await rpc("liberar_foto_de_perfil", { _user_id: A.id, _reserva: destravada.corpo });
    confere(
      "service_role: registra (trava as trocas) e cancela a limpeza de conta mantida",
      reg.status < 300 &&
        Array.isArray(listadaViva.corpo) &&
        listadaViva.corpo.length === 0 &&
        travada.corpo === null &&
        cancelou.corpo === true &&
        typeof destravada.corpo === "string",
      `registro HTTP ${reg.status}, conta viva listada=${listadaViva.corpo?.length}, travou=${travada.corpo === null}, cancelou=${cancelou.corpo}, destravou=${typeof destravada.corpo === "string"}`,
    );
    // conta excluída pela API: o gatilho registra (A tem pasta pública), a lista
    // mostra a pendência com essa pasta e a baixa de "feita" a encerra
    const del = await apagarUsuario(A.id);
    const pend = await rpc("limpezas_de_fotos_pendentes", { _limite: 10, _somente: A.id });
    const feita = await rpc("baixar_limpeza_de_fotos", { _user_id: A.id, _feita: true });
    const depois = await rpc("limpezas_de_fotos_pendentes", { _limite: 10, _somente: A.id });
    confere(
      "conta excluída: o gatilho registra a limpeza da pasta pública e a baixa encerra",
      del.status === 200 &&
        Array.isArray(pend.corpo) &&
        pend.corpo.length === 1 &&
        pend.corpo[0].pasta_publica === pasta &&
        feita.corpo === true &&
        Array.isArray(depois.corpo) &&
        depois.corpo.length === 0,
      `exclusão HTTP ${del.status}, pendentes ${pend.corpo?.length} -> ${depois.corpo?.length}, baixa=${feita.corpo}`,
    );
  }
} finally {
  const apagar = (bucket, prefixes) =>
    fetch(`${URL_}/storage/v1/object/${bucket}`, {
      method: "DELETE",
      headers: { ...svc, "content-type": "application/json" },
      body: JSON.stringify({ prefixes }),
    });
  if (caminhoDoFluxo) await apagar("fotos-profissionais", [caminhoDoFluxo]);
  for (const u of [A, B]) {
    if (!u) continue;
    await apagar("fotos-clientes", [`${u.id}/foto.webp`]);
    await apagar("fotos-profissionais", [`${u.id}/foto.webp`]);
    await apagarUsuario(u.id);
    // a conta tinha pasta pública (reserva): o gatilho registrou a limpeza; as
    // fotos acima já saíram, então dá a baixa para não deixar pendência no banco
    await fetch(`${URL_}/rest/v1/rpc/baixar_limpeza_de_fotos`, {
      method: "POST",
      headers: { ...svc, "content-type": "application/json" },
      body: JSON.stringify({ _user_id: u.id, _feita: true }),
    });
  }
}
const falhas = resultados.filter((r) => !r.ok).length;
console.log(`\n${resultados.length - falhas}/${resultados.length} provas passaram`);
process.exit(falhas ? 1 : 0);
