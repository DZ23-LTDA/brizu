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
 *
 * Com --telefone, prova a PROVA DE ENVIO (20261124002020 e 20261124002130)
 * pelo GoTrue de verdade, sem SMS nem e-mail reais: recria só o contêiner auth
 * do Supabase local com um override do compose, FORA do repositório, que
 * desliga a confirmação automática de SMS e de e-mail e fixa códigos de teste
 * (GOTRUE_SMS_TEST_OTP com 5511900002021:202021, 5511900002022:202022 e
 * 5511900002023:202023; para esses números o GoTrue não chama o provedor, que
 * o override monta com valores falsos). Os e-mails vão para a caixa SMTP local
 * (scripts/caixa-smtp-local.mjs, num contêiner com o nome do SMTP do compose).
 * Confere:
 *   (a) cadastro por código (/otp; o GoTrue grava senha aleatória): a ficha da
 *       loja com o mesmo telefone NÃO liga antes da confirmação nem com código
 *       errado, e liga com o código certo;
 *   (b) troca de telefone com código (PUT /user + /verify phone_change): liga
 *       a ficha do número novo só depois do código;
 *   (c) cadastro por telefone COM senha (/signup) confirmado pelo código: liga
 *       (com prova de envio a senha não é barreira) e desarma a conta
 *       (pré-sequestro): a senha do cadastro deixa de entrar e a sessão nova,
 *       do /verify, vale (com o refresh token);
 *   (e) link mágico de e-mail (/otp, conta nova): liga só depois de abrir o
 *       link; informa se o GoTrue gravou senha nessa conta;
 *   (i) conta de antes da 20261124002130 (confirmada, com senha, sem prova,
 *       "requer prova nova"): a próxima entrada por código (/otp + /verify)
 *       grava a prova, desarma e liga a ficha (20261124002150);
 *   (h) a TROCA não desarma: conta com senha e sessão abertas ANTES (com a
 *       confirmação automática) troca o telefone com código: liga, e a senha,
 *       o refresh token e a sessão anteriores continuam valendo, assim como a
 *       sessão nova (do /verify) — na troca, quem digita o código é o titular;
 *   com o auth já de volta à configuração do compose (confirmação automática):
 *   (d) a mesma sessão troca o telefone SEM código: a ficha do número novo não liga;
 *   (f) cadastro de e-mail COM senha confirmado sem envio: não liga;
 *   (g) cadastro de telefone COM senha confirmado sem código: não liga.
 * O auth volta à configuração do compose no fim, dê certo ou não. Fichas e
 * contas de teste são apagadas.
 * Rode sob a trava do banco (flock /tmp/brizu-ci.lock), para nenhuma prova de
 * outra sessão usar o auth com a configuração trocada.
 *   node scripts/verificar-cadastro-gotrue.mjs --telefone --override <arquivo.yml>
 *        --caixa <pasta da caixa SMTP> [--compose-dir <pasta>] [--projeto <nome>]
 * (padrões: ../brizu-local/supabase e brizu-local)
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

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

if (process.argv.includes("--telefone")) {
  process.exit(await provaTelefone());
}

function argumento(nome, padrao) {
  const i = process.argv.indexOf(nome);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}

// declaração (e não const): provaTelefone roda antes desta linha
function espera(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function chamarAuth(caminho, corpo, { metodo = "POST", token } = {}) {
  const resp = await fetch(`${url}/auth/v1${caminho}`, {
    method: metodo,
    headers: {
      apikey: chave,
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return { status: resp.status, corpo: await resp.json().catch(() => ({})) };
}

async function provaTelefone() {
  // números de teste (55 + DDD + número, como o Auth grava). Os três primeiros
  // recebem código de teste; o quarto só é usado com a confirmação automática
  // (fase d), sem envio de SMS
  const FONES = {
    otp: "5511900002021",
    troca: "5511900002022",
    senha: "5511900002023",
    semCodigo: "5511900002024",
    // cadastro com senha já de volta à confirmação automática (fase g)
    auto: "5511900002025",
    // conta com senha e sessão abertas ANTES (confirmação automática) que
    // troca o telefone com código (fase h: a troca NÃO desarma)
    antiga: "5511900002027",
    troca2: "5511900002028",
  };
  const CODIGOS = {
    [FONES.otp]: "202021",
    [FONES.troca]: "202022",
    [FONES.senha]: "202023",
    [FONES.troca2]: "202028",
  };
  const marca = Date.now();
  const EMAILS = {
    link: `prova-link-2130-${marca}@teste.invalid`,
    auto: `prova-auto-2130-${marca}@teste.invalid`,
  };
  // a hipótese do link mágico: o GoTrue grava senha também nessa conta?
  let linkComSenha = null;
  const dir = argumento("--compose-dir", join("..", "brizu-local", "supabase"));
  const projeto = argumento("--projeto", "brizu-local");
  // pasta onde a caixa SMTP local (scripts/caixa-smtp-local.mjs) grava os
  // e-mails que o GoTrue manda (o link mágico da fase e)
  const caixa = argumento("--caixa", "");
  if (!caixa) {
    console.error("--caixa <pasta> da caixa SMTP local é obrigatória (fase do link mágico)");
    return 2;
  }

  // o link de confirmação do e-mail para "para", chegado depois de "desde"
  async function linkDaCaixa(para, desde) {
    for (let i = 0; i < 30; i++) {
      for (const nome of readdirSync(caixa).sort()) {
        const caminho = join(caixa, nome);
        if (!nome.endsWith(".eml") || statSync(caminho).mtimeMs < desde - 1000) continue;
        // quoted-printable: junta as quebras suaves e decodifica =XX
        const texto = readFileSync(caminho, "utf8")
          .replace(/=\r?\n/g, "")
          .replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        if (!texto.toLowerCase().includes(para.toLowerCase())) continue;
        const achado = /https?:\/\/[^\s"'<>]*\/verify\?[^\s"'<>]*/.exec(texto);
        if (achado) return achado[0].replaceAll("&amp;", "&");
      }
      await espera(1000);
    }
    throw new Error(`o e-mail com o link para ${para} não chegou à caixa local`);
  }
  // o override fica FORA do repositório (leva os valores falsos do provedor);
  // aqui só se confere que ele desliga a confirmação automática e traz os
  // mesmos códigos de teste
  const override = argumento("--override", "");
  let textoOverride = "";
  try {
    textoOverride = override ? readFileSync(override, "utf8") : "";
  } catch {
    textoOverride = "";
  }
  const otpDoOverride = /GOTRUE_SMS_TEST_OTP:\s*"?([0-9:,]+)"?/.exec(textoOverride)?.[1] ?? "";
  if (
    !/GOTRUE_SMS_AUTOCONFIRM:\s*"?false"?/.test(textoOverride) ||
    !/GOTRUE_MAILER_AUTOCONFIRM:\s*"?false"?/.test(textoOverride) ||
    Object.entries(CODIGOS).some(([f, c]) => !otpDoOverride.split(",").includes(`${f}:${c}`)) ||
    otpDoOverride.includes(FONES.semCodigo)
  ) {
    console.error(
      "--override <arquivo> precisa desligar GOTRUE_SMS_AUTOCONFIRM e GOTRUE_MAILER_AUTOCONFIRM e trazer em GOTRUE_SMS_TEST_OTP " +
        Object.entries(CODIGOS)
          .map(([f, c]) => `${f}:${c}`)
          .join(","),
    );
    return 2;
  }

  function subirAuth(comOverride) {
    const args = ["compose", "-p", projeto, "--project-directory", dir];
    args.push("-f", join(dir, "docker-compose.yml"));
    if (comOverride) args.push("-f", override);
    args.push("up", "-d", "--no-deps", "auth");
    const r = spawnSync("docker", args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`docker compose falhou: ${r.stderr}`);
  }

  // linhas de erro recentes do log do auth (para o diagnóstico de uma falha;
  // o contêiner é recriado na restauração e o log se perde)
  function errosDoAuth() {
    const r = spawnSync("docker", ["logs", "--tail", "40", "brizu-supabase-auth"], {
      encoding: "utf8",
    });
    return `${r.stdout}${r.stderr}`
      .split(/\r?\n/)
      .filter((l) => /"level":"(error|warn)"|error/i.test(l))
      .slice(-5)
      .join(" | ");
  }

  // o auth recriado só conta quando responde com a configuração pedida
  async function esperarAuth(autoconfirm) {
    for (let i = 0; i < 90; i++) {
      try {
        const { status, corpo } = await chamarAuth("/settings", undefined, { metodo: "GET" });
        if (status === 200 && corpo.external?.phone && corpo.phone_autoconfirm === autoconfirm)
          return;
      } catch {
        // o kong responde erro enquanto o auth sobe
      }
      await espera(1000);
    }
    throw new Error(`o auth não subiu com phone_autoconfirm=${autoconfirm}`);
  }

  const falhas = [];
  const fichas = {};
  // o porquê de uma ligação que não aconteceu: o estado da conta (sem valores
  // de senha ou código) e a pendência do canal telefone
  const diagnostico = (id) =>
    sql(
      `select json_build_object(
                'com_senha', coalesce(u.encrypted_password, '') <> '',
                'email', coalesce(u.email, '<nulo>'),
                'fone', u.phone,
                'fone_confirmado', u.phone_confirmed_at is not null,
                'sso', u.is_sso_user,
                'pendencia', (select json_agg(json_build_object('canal', p.canal, 'erro', p.ultimo_erro,
                                                                 'desistiu', p.desistiu_em is not null))
                                from private.brizu_cadastro_ligacao_pendente p
                               where p.user_id = u.id))
         from auth.users u where u.id = '${id}'`,
    );
  const ligadoA = (ficha) =>
    sql(`select coalesce(auth_user_id::text, '') from public.clients where id = '${ficha}'`);
  const lista = Object.values(FONES)
    .map((f) => `'${f}'`)
    .join(",");
  const nacionais = Object.values(FONES)
    .map((f) => `'${f.slice(2)}'`)
    .join(",");
  // nada de antes pode atrapalhar: outra ficha com o mesmo telefone deixaria a
  // ligação "ambígua", e uma conta com o mesmo número faria o /otp entrar nela
  if (
    sql(`select count(*) from auth.users where phone in (${lista})`) !== "0" ||
    sql(
      `select count(*) from public.clients where regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g') in (${nacionais})`,
    ) !== "0"
  ) {
    console.error("há conta ou ficha com os telefones de teste: limpe antes de rodar");
    return 2;
  }
  let restaurado = false;
  try {
    for (const [nome, fone] of Object.entries(FONES)) {
      // a ficha da troca (b) fica noutra loja: a conta da fase (a) já liga a
      // ficha do cadastro na primeira loja, e a regra é uma ficha por conta em
      // cada loja (20261124002020)
      const pular = nome === "troca" ? 1 : 0;
      fichas[nome] = sql(
        `insert into public.clients (shop_id, name, phone)
         select id, 'Prova telefone ${nome}', '${fone.slice(2)}' from public.shops
          order by created_at offset ${pular} limit 1
         returning id`,
      );
      if (!fichas[nome]) throw new Error("sem loja no banco local para semear as fichas");
    }
    // fichas dos e-mails (fases e, f), com telefones que nenhuma conta usa
    for (const [nome, email, fone] of [
      ["link", EMAILS.link, "11900002036"],
      ["emailAuto", EMAILS.auto, "11900002037"],
    ]) {
      fichas[nome] = sql(
        `insert into public.clients (shop_id, name, phone, email)
         select id, 'Prova e-mail ${nome}', '${fone}', '${email}' from public.shops order by created_at limit 1
         returning id`,
      );
    }
    // (h, preparo) ainda na configuração do compose (confirmação automática):
    // uma conta com senha e uma sessão abertas ANTES de qualquer prova; a troca
    // de telefone com código, depois, não pode desarmá-la
    await esperarAuth(true);
    const senhaAntiga = `Prova-${Math.random().toString(36).slice(2)}-Aa1!`;
    let r = await chamarAuth("/signup", { phone: `+${FONES.antiga}`, password: senhaAntiga });
    const sessaoAntiga = r.corpo;
    if (r.status !== 200 || !sessaoAntiga.access_token || !sessaoAntiga.refresh_token)
      throw new Error(
        `(h) o cadastro com confirmação automática deveria abrir sessão (${r.status})`,
      );
    const idAntiga = sql(`select id from auth.users where phone = '${FONES.antiga}'`);

    subirAuth(true);
    await esperarAuth(false);

    // (a) cadastro sem senha por código
    r = await chamarAuth("/otp", { phone: `+${FONES.otp}`, create_user: true });
    if (r.status !== 200) throw new Error(`o /otp deveria aceitar (status ${r.status})`);
    const id = sql(`select id from auth.users where phone = '${FONES.otp}'`);
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("o /otp não criou a conta");
    const antes = JSON.parse(
      sql(`select json_build_object('enviado', confirmation_sent_at is not null,
                                    'confirmado', phone_confirmed_at is not null)
             from auth.users where id = '${id}'`),
    );
    if (!antes.enviado || antes.confirmado)
      falhas.push("(a) a conta do /otp deveria esperar o código (enviado, não confirmado)");
    if (ligadoA(fichas.otp) !== "") falhas.push("(a) ligou antes da confirmação");
    r = await chamarAuth("/verify", { type: "sms", phone: `+${FONES.otp}`, token: "000000" });
    if (r.status === 200) falhas.push("(a) o código errado foi aceito");
    if (ligadoA(fichas.otp) !== "") falhas.push("(a) ligou com o código errado");
    r = await chamarAuth("/verify", {
      type: "sms",
      phone: `+${FONES.otp}`,
      token: CODIGOS[FONES.otp],
    });
    let token = r.corpo.access_token;
    if (r.status !== 200 || !token)
      throw new Error(`(a) o código certo deveria entrar (${r.status})`);
    if (ligadoA(fichas.otp) !== id)
      falhas.push(`(a) não ligou depois do código certo: ${diagnostico(id)}`);

    // (b) troca de telefone com código
    await espera(1500);
    r = await chamarAuth("/user", { phone: `+${FONES.troca}` }, { metodo: "PUT", token });
    if (r.status !== 200) throw new Error(`(b) a troca deveria ser pedida (status ${r.status})`);
    if (sql(`select coalesce(phone_change,'') from auth.users where id = '${id}'`) !== FONES.troca)
      falhas.push("(b) a troca deveria esperar o código do número novo");
    if (ligadoA(fichas.troca) !== "") falhas.push("(b) ligou o número novo antes do código");
    r = await chamarAuth("/verify", {
      type: "phone_change",
      phone: `+${FONES.troca}`,
      token: CODIGOS[FONES.troca],
    });
    if (r.status !== 200) throw new Error(`(b) o código da troca deveria entrar (${r.status})`);
    token = r.corpo.access_token ?? token;
    if (sql(`select phone from auth.users where id = '${id}'`) !== FONES.troca)
      falhas.push("(b) o telefone da conta deveria ser o novo");
    if (ligadoA(fichas.troca) !== id)
      falhas.push(`(b) não ligou o número novo depois do código: ${diagnostico(id)}`);

    // (c) cadastro por telefone COM senha (a senha de quem cadastrou; o
    // código chega ao dono do número)
    const senhaCadastro = `Prova-${Math.random().toString(36).slice(2)}-Aa1!`;
    r = await chamarAuth("/signup", { phone: `+${FONES.senha}`, password: senhaCadastro });
    if (r.status !== 200) throw new Error(`(c) o cadastro com senha deveria passar (${r.status})`);
    r = await chamarAuth("/verify", {
      type: "sms",
      phone: `+${FONES.senha}`,
      token: CODIGOS[FONES.senha],
    });
    const sessaoCadastro = r.corpo;
    if (r.status !== 200 || !sessaoCadastro.access_token)
      throw new Error(`(c) o código deveria entrar (${r.status})`);
    const idSenha = sql(`select id from auth.users where phone = '${FONES.senha}'`);
    // com a prova de envio (código confirmado), a senha não é barreira
    // (20261124002130)
    if (ligadoA(fichas.senha) !== idSenha)
      falhas.push(`(c) conta com senha e código confirmado deveria ligar: ${diagnostico(idSenha)}`);
    // desarmada pela prova (pré-sequestro): a senha foi apagada
    if (
      sql(
        `select (coalesce(encrypted_password, '') = '')::text from auth.users where id = '${idSenha}'`,
      ) !== "true"
    )
      falhas.push("(c) a prova de envio deveria apagar a senha da conta");
    r = await chamarAuth("/token?grant_type=password", {
      phone: `+${FONES.senha}`,
      password: senhaCadastro,
    });
    if (r.status === 200) falhas.push("(c) a senha do cadastro ainda entra depois do desarme");
    r = await chamarAuth("/user", undefined, { metodo: "GET", token: sessaoCadastro.access_token });
    if (r.status !== 200) falhas.push(`(c) a sessão nova, do /verify, deveria valer (${r.status})`);
    r = await chamarAuth("/token?grant_type=refresh_token", {
      refresh_token: sessaoCadastro.refresh_token,
    });
    if (r.status !== 200) falhas.push(`(c) o refresh token novo deveria valer (${r.status})`);

    // (i) conta de ANTES da 20261124002130 (confirmada, com a senha do /otp,
    // sem prova, marcada "conta com senha"): a próxima entrada por código grava
    // a prova, desarma e liga (20261124002150). A conta da fase (c) é posta
    // nesse estado e ganha uma ficha nova noutra loja
    sql(`delete from private.brizu_cadastro_prova_canal where user_id = '${idSenha}'`);
    sql(
      `update auth.users set encrypted_password = '$2a$10$abcdefghijklmnopqrstuv' where id = '${idSenha}'`,
    );
    sql(
      `select private.brizu_cadastro_requer_prova_nova('${idSenha}', 'phone', 'conta com senha')`,
    );
    fichas.reconf = sql(
      `insert into public.clients (shop_id, name, phone)
       select id, 'Prova telefone reconfirmação', '${FONES.senha.slice(2)}' from public.shops
        order by created_at offset 2 limit 1
       returning id`,
    );
    await espera(1500);
    r = await chamarAuth("/otp", { phone: `+${FONES.senha}` });
    if (r.status !== 200)
      throw new Error(`(i) o /otp da conta antiga deveria aceitar (${r.status})`);
    if (ligadoA(fichas.reconf) !== "") falhas.push("(i) ligou antes do código");
    r = await chamarAuth("/verify", {
      type: "sms",
      phone: `+${FONES.senha}`,
      token: CODIGOS[FONES.senha],
    });
    if (r.status !== 200)
      throw new Error(`(i) o código da conta antiga deveria entrar (${r.status})`);
    if (ligadoA(fichas.reconf) !== idSenha)
      falhas.push(`(i) a entrada por código deveria ligar a conta antiga: ${diagnostico(idSenha)}`);
    if (
      sql(
        `select (coalesce(encrypted_password, '') = '')::text from auth.users where id = '${idSenha}'`,
      ) !== "true"
    )
      falhas.push("(i) a entrada por código deveria desarmar a conta antiga (apagar a senha)");
    if (
      sql(
        `select count(*) from private.brizu_cadastro_prova_canal where user_id = '${idSenha}' and canal = 'phone'`,
      ) !== "1"
    )
      falhas.push("(i) a entrada por código deveria gravar a prova do número");

    // (h) a conta com senha e sessão ANTERIORES troca o telefone com código:
    // liga e NÃO desarma (decisão do orquestrador, rodada 4) — a senha, o
    // refresh token e a sessão anteriores continuam valendo, e a sessão nova
    // do /verify também
    await espera(1500);
    r = await chamarAuth(
      "/user",
      { phone: `+${FONES.troca2}` },
      { metodo: "PUT", token: sessaoAntiga.access_token },
    );
    if (r.status !== 200) throw new Error(`(h) a troca deveria ser pedida (status ${r.status})`);
    r = await chamarAuth("/verify", {
      type: "phone_change",
      phone: `+${FONES.troca2}`,
      token: CODIGOS[FONES.troca2],
    });
    const sessaoNova = r.corpo;
    if (r.status !== 200 || !sessaoNova.access_token)
      throw new Error(`(h) o código da troca deveria entrar (${r.status})`);
    if (ligadoA(fichas.troca2) !== idAntiga)
      falhas.push(`(h) não ligou o número novo depois do código: ${diagnostico(idAntiga)}`);
    r = await chamarAuth("/token?grant_type=password", {
      phone: `+${FONES.troca2}`,
      password: senhaAntiga,
    });
    if (r.status !== 200)
      falhas.push(`(h) a troca não desarma: a senha deveria entrar (${r.status})`);
    r = await chamarAuth("/token?grant_type=refresh_token", {
      refresh_token: sessaoAntiga.refresh_token,
    });
    if (r.status !== 200)
      falhas.push(`(h) a troca não desarma: o refresh token anterior deveria valer (${r.status})`);
    r = await chamarAuth("/user", undefined, { metodo: "GET", token: sessaoAntiga.access_token });
    if (r.status !== 200)
      falhas.push(`(h) a troca não desarma: a sessão anterior deveria valer (${r.status})`);
    r = await chamarAuth("/user", undefined, { metodo: "GET", token: sessaoNova.access_token });
    if (r.status !== 200) falhas.push(`(h) a sessão nova, do /verify, deveria valer (${r.status})`);
    r = await chamarAuth("/token?grant_type=refresh_token", {
      refresh_token: sessaoNova.refresh_token,
    });
    if (r.status !== 200) falhas.push(`(h) o refresh token novo deveria valer (${r.status})`);

    // (e) link mágico de e-mail (/otp com e-mail, conta nova): o GoTrue grava
    // senha também aqui? O link chega à caixa local e é confirmado
    const inicioCaixa = Date.now();
    r = await chamarAuth("/otp", { email: EMAILS.link, create_user: true });
    if (r.status !== 200)
      throw new Error(
        `(e) o link mágico deveria ser pedido (status ${r.status}: ${JSON.stringify(r.corpo)}); ` +
          `log do auth: ${errosDoAuth()}`,
      );
    const idLink = sql(`select id from auth.users where email = '${EMAILS.link}'`);
    if (!/^[0-9a-f-]{36}$/.test(idLink)) throw new Error("(e) o /otp de e-mail não criou a conta");
    const antesLink = JSON.parse(
      sql(`select json_build_object('com_senha', coalesce(encrypted_password, '') <> '',
                                    'enviado', confirmation_sent_at is not null,
                                    'confirmado', email_confirmed_at is not null)
             from auth.users where id = '${idLink}'`),
    );
    linkComSenha = antesLink.com_senha;
    if (!antesLink.enviado || antesLink.confirmado)
      falhas.push("(e) a conta do link mágico deveria esperar o link (enviado, não confirmado)");
    if (ligadoA(fichas.link) !== "") falhas.push("(e) ligou antes de abrir o link");
    const link = await linkDaCaixa(EMAILS.link, inicioCaixa);
    const alvo = new URL(link);
    const verificar = new URL(`${url}/auth/v1/verify`);
    for (const chaveQ of ["token", "type"]) {
      verificar.searchParams.set(chaveQ, alvo.searchParams.get(chaveQ) ?? "");
    }
    // abrir o link: o GoTrue confirma e redireciona (não seguimos o redirect)
    await fetch(verificar, { headers: { apikey: chave }, redirect: "manual" });
    if (
      sql(
        `select (email_confirmed_at is not null)::text from auth.users where id = '${idLink}'`,
      ) !== "true"
    )
      throw new Error("(e) abrir o link deveria confirmar o e-mail");
    if (ligadoA(fichas.link) !== idLink)
      falhas.push(`(e) não ligou depois do link: ${diagnostico(idLink)}`);

    // (d) de volta à configuração do compose (confirmação automática): troca
    // sem código, pela mesma sessão
    subirAuth(false);
    await esperarAuth(true);
    // só depois de o auth responder com a configuração do compose: se a espera
    // falhar, o finally tenta voltar de novo
    restaurado = true;
    r = await chamarAuth("/user", { phone: `+${FONES.semCodigo}` }, { metodo: "PUT", token });
    if (r.status !== 200) throw new Error(`(d) a troca deveria passar (status ${r.status})`);
    const depois = JSON.parse(
      sql(`select json_build_object('fone', phone, 'confirmado', phone_confirmed_at is not null)
             from auth.users where id = '${id}'`),
    );
    // sem a troca confirmada sozinha, a não-ligação passaria sem exercitar nada
    if (depois.fone !== FONES.semCodigo || !depois.confirmado)
      falhas.push("(d) a troca deveria entrar confirmada sem código (confirmação automática)");
    if (ligadoA(fichas.semCodigo) !== "") falhas.push("(d) troca sem código não pode ligar");

    // (f) e-mail com senha confirmado automaticamente (sem envio): não liga
    r = await chamarAuth("/signup", {
      email: EMAILS.auto,
      password: `Prova-${Math.random().toString(36).slice(2)}-Aa1!`,
    });
    if (r.status !== 200) throw new Error(`(f) o cadastro deveria passar (${r.status})`);
    const idAuto = sql(`select id from auth.users where email = '${EMAILS.auto}'`);
    if (
      sql(`select (email_confirmed_at is not null and confirmation_sent_at is null)::text
             from auth.users where id = '${idAuto}'`) !== "true"
    )
      falhas.push("(f) a conta deveria nascer confirmada sem envio (confirmação automática)");
    if (ligadoA(fichas.emailAuto) !== "")
      falhas.push("(f) e-mail com senha confirmado sem envio não pode ligar");

    // (g) o mesmo pelo telefone: cadastro com senha confirmado sem código
    r = await chamarAuth("/signup", {
      phone: `+${FONES.auto}`,
      password: `Prova-${Math.random().toString(36).slice(2)}-Aa1!`,
    });
    if (r.status !== 200) throw new Error(`(g) o cadastro deveria passar (${r.status})`);
    if (
      sql(`select (phone_confirmed_at is not null and confirmation_sent_at is null)::text
             from auth.users where phone = '${FONES.auto}'`) !== "true"
    )
      falhas.push("(g) a conta deveria nascer confirmada sem código (confirmação automática)");
    if (ligadoA(fichas.auto) !== "")
      falhas.push("(g) telefone com senha confirmado sem código não pode ligar");
  } catch (e) {
    falhas.push(e.message);
  } finally {
    try {
      if (!restaurado) {
        subirAuth(false);
        await esperarAuth(true);
      }
      // de volta, sem nenhum resto do override (só os NOMES das variáveis)
      const r = spawnSync(
        "docker",
        ["inspect", "brizu-supabase-auth", "--format", "{{range .Config.Env}}{{println .}}{{end}}"],
        { encoding: "utf8" },
      );
      const env = (r.stdout ?? "").split(/\r?\n/);
      if (
        r.status !== 0 ||
        !env.includes("GOTRUE_SMS_AUTOCONFIRM=true") ||
        !env.includes("GOTRUE_MAILER_AUTOCONFIRM=true") ||
        env.some((l) => /^GOTRUE_SMS_(TEST_OTP|PROVIDER|TWILIO_)/.test(l))
      ) {
        throw new Error("sobrou configuração do override no contêiner");
      }
    } catch (e) {
      falhas.push(`o auth NÃO voltou à configuração do compose: ${e.message}`);
    }
    const ids = Object.values(fichas).filter(Boolean);
    if (ids.length)
      sql(`delete from public.clients where id in (${ids.map((f) => `'${f}'`).join(",")})`);
    sql(
      `delete from auth.users where phone in (${lista}) or email in ('${EMAILS.link}', '${EMAILS.auto}')`,
    );
  }
  if (
    sql(
      `select count(*) from auth.users where phone in (${lista}) or email in ('${EMAILS.link}', '${EMAILS.auto}')`,
    ) !== "0"
  )
    falhas.push("as contas de teste não foram apagadas");
  // o achado do link mágico, com ou sem falha
  console.log(
    `link mágico (/otp de e-mail): conta nova com senha gravada pelo GoTrue = ${linkComSenha}`,
  );
  if (falhas.length) {
    console.error("FALHOU:\n- " + falhas.join("\n- "));
    return 1;
  }
  console.log(
    "ok: com prova de envio (código ou link confirmado) liga, com ou sem senha; confirmação automática ou troca sem código não liga",
  );
  return 0;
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
