#!/usr/bin/env node
/**
 * Roda no Supabase LOCAL (contêiner brizu-supabase-db) as verificações de banco
 * que nada mais executava: supabase/verificacoes/*.sql e os tests/sql que não
 * estão em scripts/test-booking-readiness.mjs.
 *
 *   npm run test:db-local                       (contêiner padrão)
 *   BRIZU_DB_CONTAINER=outro npm run test:db-local
 *
 * Garantias:
 *  - Só roda em banco marcado como local (tabela private.ambiente_local E a
 *    marca app.ambiente=local gravada por ALTER DATABASE). Produção não tem as
 *    marcas: o script recusa antes de tocar em qualquer dado.
 *  - Cada .sql roda com ON_ERROR_STOP dentro da sua própria transação, que o
 *    roteiro desfaz (ROLLBACK). Os roteiros .sh gravam de verdade (precisam de
 *    duas conexões) e apagam o que criaram no fim.
 *  - Não deixa dado: conta as linhas de todas as tabelas antes e depois de cada
 *    arquivo e falha se alguma contagem mudou (fora as tabelas que o próprio
 *    app local muda sozinho, listadas em VOLATEIS). O banco local é
 *    compartilhado (outras sessões, o app, o pg_cron): uma diferença é
 *    reconferida 3 vezes, com 10 s entre elas, e só falha se continuar — um
 *    roteiro alheio que cria e apaga os seus dados não acusa sobra falsa.
 *  - Uma execução por vez: o script segura uma trava de sessão no banco
 *    (pg_advisory_lock) do começo ao fim; uma segunda cópia espera. No CI o job
 *    também tem grupo de concorrência único.
 *  - Falha (saída 1) se qualquer verificação falhar.
 */
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CONTAINER = process.env.BRIZU_DB_CONTAINER || "brizu-supabase-db";

/** Verificação de DEPLOY em produção (exige Vault e cron agendados): não é teste local. */
const FORA = new Set(["supabase/verificacoes/deploy-rotinas-agendadas.sql"]);

/** Já rodam em banco descartável pelo scripts/test-booking-readiness.mjs (CI). */
const JA_NO_CI = new Set([
  "tests/sql/booking-readiness-assignment-fixture.sql",
  "tests/sql/booking-readiness-assignment-assertions.sql",
  "tests/sql/booking-duration-fixture.sql",
  "tests/sql/booking-duration-assertions.sql",
  "tests/sql/evolution-operation-fixture.sql",
  "tests/sql/evolution-operation-assertions.sql",
]);

/**
 * Tabelas que o app local e o pg_cron mudam sozinhos enquanto o script roda, e
 * por isso ficam fora da prova de "não deixou dado":
 *  - auth.audit_log_entries, refresh_tokens, sessions, flow_state,
 *    mfa_amr_claims: login e
 *    renovação de sessão de quem usa o app local;
 *  - cron.job_run_details, net._http_response, net.http_request_queue: cada
 *    rotina agendada do pg_cron e cada chamada HTTP do pg_net;
 *  - rate_limit_buckets, idempotency_keys: contadores e chaves que toda
 *    requisição do app grava;
 *  - domain_events, outbox_events: eventos que o app emite e o consumidor apaga;
 *  - marketplace_events, blog_post_views: telemetria de navegação.
 */
const VOLATEIS = new Set([
  "auth.audit_log_entries",
  "auth.refresh_tokens",
  "auth.sessions",
  "auth.flow_state",
  "auth.mfa_amr_claims",
  "cron.job_run_details",
  "net._http_response",
  "net.http_request_queue",
  "public.rate_limit_buckets",
  "public.idempotency_keys",
  "public.domain_events",
  "public.outbox_events",
  // o despachante da fila (outbox) move para cá o que falha sem parar: muda
  // sozinho, por atividade alheia ao roteiro
  "public.dead_letter_events",
  "public.marketplace_events",
  "public.blog_post_views",
]);

/**
 * Roteiros que precisam de superusuário. estado-assinatura-atomico faz
 * SET SESSION AUTHORIZATION authenticator para provar a guarda como a API a vê
 * (os gatilhos de shops liberam session_user = postgres; via PostgREST a sessão
 * é authenticator). No Supabase o postgres não é superusuário; supabase_admin é.
 */
// Rodando como postgres, esse roteiro dá FALSO POSITIVO: "a dona não pode
// alterar plan_origem" falha porque guard_shop_privileged_columns libera
// session_user = postgres (a sessão direta do servidor), e o UPDATE passa. Pela
// API (authenticator) o gatilho barra. Por isso ele roda como supabase_admin.
// fila-espera-equipe faz o mesmo pela mesma razão: is_shop_staff libera session_user
// = postgres, então a prova por papel só vale numa sessão authenticator.
const USUARIO = new Map([
  ["supabase/verificacoes/estado-assinatura-atomico.sql", "supabase_admin"],
  ["supabase/verificacoes/fila-espera-equipe.sql", "supabase_admin"],
  // vitrine-publica-da-loja: prova como anon e como logado sem vínculo, via authenticator
  ["supabase/verificacoes/vitrine-publica-da-loja.sql", "supabase_admin"],
  // cartao-do-cliente-gerencia: prova por papel (recepção x gerente x dona), via authenticator
  ["supabase/verificacoes/cartao-do-cliente-gerencia.sql", "supabase_admin"],
  // referencia-externa-so-servidor: a dona logada (authenticator) não forja external_ref
  ["supabase/verificacoes/referencia-externa-so-servidor.sql", "supabase_admin"],
  // gerencia-sem-super-admin: matriz por papel das 23 superfícies de is_shop_manager, via authenticator
  ["supabase/verificacoes/gerencia-sem-super-admin.sql", "supabase_admin"],
  // clientes-com-clube: prova por papel (recepção x outra loja x sem vínculo), via authenticator
  ["supabase/verificacoes/clientes-com-clube.sql", "supabase_admin"],
  // pagar-comissoes-so-dona: dona x outra dona x gerente x super_admin x anon, via authenticator
  ["supabase/verificacoes/pagar-comissoes-so-dona.sql", "supabase_admin"],
  // checkin-janela-e-desfazer-chegada: desfazer chegada por papel e loja em modo
  // leitura (dz23_can_write libera session_user postgres), via authenticator
  ["tests/sql/checkin-janela-e-desfazer-chegada.sql", "supabase_admin"],
  // rpcs-da-sessao: baixa de pacote, horário, conflito e trava por papel e loja em
  // modo leitura, via authenticator
  ["tests/sql/rpcs-da-sessao.sql", "supabase_admin"],
  // convite-pre-cadastro-atomico: emissão do convite como a API (service_role via
  // authenticator), quem não é super_admin e falha forçada na gravação
  ["tests/sql/convite-pre-cadastro-atomico.sql", "supabase_admin"],
  // convite-reemissao-forcada: status esperado conferido com a linha travada e
  // reemissão forçada com motivo e auditoria (20261124002080), via authenticator
  ["tests/sql/convite-reemissao-forcada.sql", "supabase_admin"],
  // registrar-token-aparelho: troca atômica de dono do token de push
  // (20261124002110), via authenticator
  ["tests/sql/registrar-token-aparelho.sql", "supabase_admin"],
  // super-admin-exige-aal2: o papel super_admin só com o segundo fator, por papel e
  // JWT (aal1, sem aal, aal2, dona, service_role), via authenticator
  ["tests/sql/super-admin-exige-aal2.sql", "supabase_admin"],
  // plataforma-cria-loja-atomica: criação de loja como a API (service_role via
  // authenticator), falha forçada no meio e repetição com a mesma chave
  ["tests/sql/plataforma-cria-loja-atomica.sql", "supabase_admin"],
]);

function psql(args, input, usuario = "postgres") {
  return spawnSync(
    "docker",
    [
      "exec",
      "-i",
      // marca que alguns roteiros exigem; sozinha não faz nada (a guarda abaixo
      // confere as marcas do banco antes de rodar qualquer roteiro)
      "-e",
      "PGOPTIONS=-c brizu.verificacao_local=sim",
      CONTAINER,
      "psql",
      "-X",
      "-U",
      usuario,
      "-d",
      "postgres",
      ...args,
    ],
    { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
}

function consulta(sql) {
  const r = psql(["-At", "-v", "ON_ERROR_STOP=1", "-c", sql]);
  if (r.status !== 0) throw new Error(`consulta falhou: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

// ── guarda: só banco local ────────────────────────────────────────────────────
const SQL_GUARDA = `
  select (to_regclass('private.ambiente_local') is not null)::text || '|' ||
         exists(select 1 from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
                 where d.datname = current_database()
                   and 'app.ambiente=local' = any(s.setconfig))::text`;
const guarda = consulta(SQL_GUARDA);
if (guarda !== "true|true") {
  console.error(
    `RECUSADO: ${CONTAINER} não tem as duas marcas de banco local ` +
      "(private.ambiente_local e app.ambiente=local). Este script nunca roda fora do PC.",
  );
  process.exit(2);
}

// ── contagem de linhas de todas as tabelas (para provar que nada ficou) ───────
const SQL_CONTAGEM = `
  select coalesce(string_agg(n.nspname || '.' || c.relname || '=' ||
    (xpath('/row/c/text()', query_to_xml(
       format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text,
    E'\\n' order by n.nspname, c.relname), '')
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind = 'r'
     and n.nspname in ('public', 'private', 'auth', 'storage', 'vault', 'cron')`;
/**
 * Além da contagem, o CONTEÚDO das tabelas que decidem acesso (um UPDATE
 * comitado em shops, por exemplo, não muda a contagem). Hash de todas as linhas.
 * Ficam de fora as que o uso normal do app local muda (auth.users a cada login,
 * agendamentos e clientes de outras sessões testando a tela): nelas vale a
 * contagem.
 */
const CRITICAS = ["public.shops", "public.shop_members", "public.user_roles", "storage.buckets"];
const SQL_CONTEUDO = `
  select coalesce(string_agg(t || '#' ||
    (xpath('/row/h/text()', query_to_xml(
       format('select md5(coalesce(string_agg(x::text, %L order by x::text), %L)) as h from %s x',
              '|', '', t), false, true, '')))[1]::text, E'\\n' order by t), '')
    from unnest(array[${CRITICAS.map((t) => `'${t}'`).join(",")}]) t
   where to_regclass(t) is not null`;
const SQL_ESTRUTURA = `
  select (select count(*) from pg_trigger where not tgisinternal) || ' gatilhos, ' ||
         (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('public', 'private')) || ' funções, ' ||
         (select count(*) from cron.job) || ' rotinas'`;

function retrato() {
  const linhas = new Map();
  for (const l of consulta(SQL_CONTAGEM).split("\n").filter(Boolean)) {
    const i = l.lastIndexOf("=");
    linhas.set(l.slice(0, i), l.slice(i + 1));
  }
  for (const l of consulta(SQL_CONTEUDO).split("\n").filter(Boolean)) {
    const i = l.lastIndexOf("#");
    linhas.set(`conteúdo de ${l.slice(0, i)}`, l.slice(i + 1));
  }
  return { linhas, estrutura: consulta(SQL_ESTRUTURA) };
}

function diferencas(antes, depois) {
  const out = [];
  const nomes = new Set([...antes.linhas.keys(), ...depois.linhas.keys()]);
  for (const t of nomes) {
    if (VOLATEIS.has(t)) continue;
    const a = antes.linhas.get(t) ?? "(ausente)";
    const d = depois.linhas.get(t) ?? "(ausente)";
    if (a !== d) out.push(`${t}: ${a} -> ${d}`);
  }
  if (antes.estrutura !== depois.estrutura) {
    out.push(`estrutura: ${antes.estrutura} -> ${depois.estrutura}`);
  }
  return out;
}

// ── lista do que roda ─────────────────────────────────────────────────────────
const lista = (pasta, ext) =>
  readdirSync(pasta)
    .filter((f) => f.endsWith(ext))
    .sort()
    .map((f) => join(pasta, f).replaceAll("\\", "/"));

const sqls = [...lista("supabase/verificacoes", ".sql"), ...lista("tests/sql", ".sql")].filter(
  (f) => !FORA.has(f) && !JA_NO_CI.has(f),
);
/**
 * Roteiros .sh: rodam no host (precisam de duas conexões ao banco e usam
 * `docker exec brizu-supabase-db` FIXO). Por isso: só os da lista fechada abaixo
 * (um .sh novo em tests/sql não roda sozinho: falha até entrar aqui, revisado),
 * só quando o alvo guardado é esse mesmo contêiner, com a guarda reconferida
 * antes de cada um e sem variáveis PG* herdadas.
 */
const SH_PERMITIDOS = new Set([
  "tests/sql/acl-corte-espelha-migracoes.sh",
  "tests/sql/assistente-publicar-concorrencia.sh",
  "tests/sql/brizu-feriados-concorrencia.sh",
  "tests/sql/checkin-janela-concorrencia.sh",
  "tests/sql/cliente-remarca-concorrencia.sh",
  "tests/sql/convite-pre-cadastro-concorrencia.sh",
  "tests/sql/convite-reemissao-concorrencia.sh",
  "tests/sql/registrar-token-concorrencia.sh",
  "tests/sql/exclusao-de-conta-concorrencia.sh",
  "tests/sql/foto-exclusao-corrida.sh",
  "tests/sql/google-bloqueio-concorrencia.sh",
  "tests/sql/google-contatos-concorrencia.sh",
  "tests/sql/pedido-humano-concorrencia.sh",
  "tests/sql/rate-limit-concorrencia.sh",
  "tests/sql/sofia-acao-concorrencia.sh",
  "tests/sql/sofia-confirmacao-concorrencia.sh",
  "tests/sql/sofia-reserva-concorrencia.sh",
  "tests/sql/whatsapp-reserva-concorrencia.sh",
]);
const CONTAINER_DOS_SH = "brizu-supabase-db";
const scriptsSh = lista("tests/sql", ".sh");
const ambienteSh = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^PG|^DATABASE_URL$/i.test(k)),
);

// ── uma execução por vez (trava de sessão no banco) ─────────────────────────────
// psql aberto segurando pg_advisory_lock até o fim do script; a 2ª cópia espera.
const trava = spawn(
  "docker",
  [
    "exec",
    "-i",
    CONTAINER,
    "psql",
    "-X",
    "-q",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-At",
  ],
  { stdio: ["pipe", "pipe", "inherit"] },
);
trava.stdin.write("select pg_advisory_lock(hashtext('brizu-test-db-local'));\nselect 'travado';\n");
await new Promise((ok, falha) => {
  let saida = "";
  // outra cópia pode segurar a trava por uma rodada inteira (~10 min)
  const prazo = setTimeout(
    () => falha(new Error("trava do test-db-local: 20 min sem conseguir")),
    20 * 60_000,
  );
  trava.stdout.on("data", (b) => {
    saida += b;
    if (saida.includes("travado")) {
      clearTimeout(prazo);
      ok();
    }
  });
  trava.on("error", (e) => falha(e));
  trava.on("exit", (c) =>
    falha(new Error(`não consegui a trava do test-db-local (psql saiu com ${c})`)),
  );
});
process.on("exit", () => trava.kill());

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ── execução ──────────────────────────────────────────────────────────────────
const filtro = process.argv[2];
const resultados = [];
for (const arquivo of [...sqls, ...scriptsSh]) {
  if (filtro && !arquivo.includes(filtro)) continue;
  if (arquivo.endsWith(".sh")) {
    let motivo = null;
    if (!SH_PERMITIDOS.has(arquivo)) motivo = "roteiro .sh fora da lista fechada (SH_PERMITIDOS)";
    else if (CONTAINER !== CONTAINER_DOS_SH)
      motivo = `roteiro .sh usa ${CONTAINER_DOS_SH} fixo; o alvo guardado é ${CONTAINER}`;
    else if (consulta(SQL_GUARDA) !== "true|true") motivo = "guarda de banco local falhou";
    if (motivo) {
      console.log(`FALHA ${arquivo}\n      ${motivo}`);
      resultados.push({ arquivo, ok: false });
      continue;
    }
  }
  if (arquivo.endsWith(".sql")) {
    // o .sql tem de se desfazer sozinho: ROLLBACK no fim e nenhum COMMIT (um
    // UPDATE comitado em tabela fora das críticas não mudaria a contagem)
    const texto = readFileSync(arquivo, "utf8").replace(/--[^\n]*/g, "");
    if (!/^\s*ROLLBACK\s*;/im.test(texto) || /^\s*COMMIT\s*;/im.test(texto)) {
      console.log(
        `FALHA ${arquivo}\n      o roteiro precisa de BEGIN ... ROLLBACK e não pode ter COMMIT`,
      );
      resultados.push({ arquivo, ok: false });
      continue;
    }
  }
  // R15: todo roteiro .sh da lista fechada tem o modo --limpar (limpeza por
  // marcador da própria prova). Ele roda ANTES do retrato (sobra de execução
  // morta sai antes da foto e não vira "diferença") e DEPOIS do roteiro (passou,
  // falhou ou estourou o tempo: o trap pode não ter rodado). Sem o modo, rodar o
  // roteiro com o argumento repetiria a prova inteira: é falha.
  const comLimpar = arquivo.endsWith(".sh")
    ? readFileSync(arquivo, "utf8").includes('"${1:-}" = "--limpar"')
    : null;
  // prazo de 30 min: o pior caso do auxiliar é 5 x (120 s + 120 s + 5 s), mais
  // até 3 min nas sessões
  const limparSh = () =>
    comLimpar
      ? spawnSync("sh", [arquivo, "--limpar"], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
          env: ambienteSh,
          timeout: 30 * 60_000,
        })
      : { status: 1, stdout: "roteiro .sh sem o modo --limpar (R15)", stderr: "" };
  const limpezaOk = (l) => !l || (l.status === 0 && !l.error);
  const motivoLimpeza = (l) =>
    `${l.stdout || ""}${l.stderr || ""}`.trim().slice(-600) ||
    (l.error ? `${l.error.code || l.error.message}` : `${l.status}`);
  const preLimpeza = arquivo.endsWith(".sh") ? limparSh() : null;
  if (!limpezaOk(preLimpeza)) {
    console.log(
      `FALHA ${arquivo}\n      LIMPEZA PRÉVIA POR MARCADOR FALHOU (sh ${arquivo} --limpar): ${motivoLimpeza(preLimpeza)}`,
    );
    resultados.push({ arquivo, ok: false });
    continue;
  }
  const antes = retrato();
  const inicio = Date.now();
  // prazo do roteiro .sh (60 min): se travar, a limpeza por marcador ainda roda
  const r = arquivo.endsWith(".sh")
    ? spawnSync("sh", [arquivo], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env: ambienteSh,
        timeout: 60 * 60_000,
      })
    : psql(
        ["-q", "-v", "ON_ERROR_STOP=1", "-v", "prova_local=1"],
        readFileSync(arquivo, "utf8"),
        USUARIO.get(arquivo),
      );
  // a foto sai ANTES do --limpar, senão a limpeza por marcador apagaria uma
  // sobra que a própria prova deixou sem acusar; sempre, inclusive quando o
  // roteiro falhou ou expirou, para o que ele deixou ficar registrado
  let sobrasDoRoteiro = diferencas(antes, retrato());
  for (let i = 0; i < 3 && sobrasDoRoteiro.length; i++) {
    await esperar(10_000);
    sobrasDoRoteiro = diferencas(antes, retrato());
  }
  const limpeza = arquivo.endsWith(".sh") ? limparSh() : null;
  let sobras = diferencas(antes, retrato());
  // banco compartilhado: reconfere antes de acusar (ver cabeçalho)
  for (let i = 0; i < 3 && sobras.length; i++) {
    await esperar(10_000);
    sobras = diferencas(antes, retrato());
  }
  const limpou = limpezaOk(limpeza);
  const ok =
    r.status === 0 && !r.error && sobras.length === 0 && sobrasDoRoteiro.length === 0 && limpou;
  const seg = ((Date.now() - inicio) / 1000).toFixed(1);
  console.log(`${ok ? "OK   " : "FALHA"} ${arquivo} (${seg}s)`);
  if (r.error) {
    // ex.: `sh` fora do PATH (rodar pelo Git Bash no Windows)
    console.log(`      não executou: ${r.error.code || r.error.message}`);
  } else if (r.status !== 0) {
    const erro = `${r.stderr || ""}\n${r.stdout || ""}`
      .split("\n")
      .filter((l) => /ERRO|ERROR|FALHOU|FATAL|exception/i.test(l))
      .slice(0, 6)
      .join("\n");
    console.log(`      saída ${r.status}: ${erro || (r.stderr || r.stdout).slice(-600)}`);
  }
  if (!limpou) {
    console.log(
      `      LIMPEZA POR MARCADOR FALHOU (sh ${arquivo} --limpar): ${motivoLimpeza(limpeza)}`,
    );
  }
  for (const s of sobrasDoRoteiro)
    console.log(`      DADO DEIXADO PELO ROTEIRO (antes do --limpar): ${s}`);
  for (const s of sobras) console.log(`      DADO DEIXADO: ${s}`);
  resultados.push({ arquivo, ok });
}

// ── paridade: o que os testes de contrato leem = o que o banco tem ───────────
// tests/support/schema-brizu.ts monta a definição vigente de cada função a
// partir das migrações (os testes de texto do banco leem dela). Aqui cada função
// de public/private no banco aplicado é comparada, corpo a corpo, com o que
// funcao() devolve: nenhuma pode faltar nem sobrar (sobrecarga apagada).
if (!filtro || "paridade".includes(filtro)) {
  const { funcao, blocosDaFuncao, atributosDaFuncao, normalizarSearchPath, compacto, assinatura } =
    await import(pathToFileURL(resolve("tests/support/schema-brizu.ts")).href);
  const bruto = consulta(`
    select coalesce(json_agg(json_build_object('n', n.nspname || '.' || p.proname, 'src', p.prosrc, 'definer', p.prosecdef, 'config', p.proconfig, 'args', pg_get_function_identity_arguments(p.oid))), '[]')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private') and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`);
  const doBanco = new Map();
  for (const f of JSON.parse(bruto)) {
    if (!doBanco.has(f.n)) doBanco.set(f.n, []);
    doBanco.get(f.n).push({
      corpo: compacto(f.src),
      // identidade da sobrecarga, na mesma forma normalizada do bloco da migração
      assinatura: assinatura(`x(${f.args})`),
      definer: f.definer,
      // proconfig: ["search_path=public, pg_temp", ...]
      searchPath:
        (f.config ?? [])
          .filter((c) => c.toLowerCase().startsWith("search_path="))
          .map((c) => normalizarSearchPath(c.slice("search_path=".length)))[0] ?? null,
    });
  }
  const corpoDe = (bloco) => {
    const m = bloco.match(/\bAS\s+(\$[A-Za-z0-9_]*\$)([\s\S]*?)\1/i);
    return m ? compacto(m[2]) : "";
  };
  const erros = [];
  for (const [nome, banco] of doBanco) {
    let blocos;
    try {
      blocos = blocosDaFuncao(nome).map((b) => ({
        corpo: corpoDe(b),
        assinatura: assinatura(b),
        ...atributosDaFuncao(b),
      }));
    } catch (e) {
      erros.push(`${nome}: ${e.message}`);
      continue;
    }
    for (const v of banco) {
      // por sobrecarga: mesma assinatura E mesmo corpo
      const par = blocos.find((b) => b.assinatura === v.assinatura);
      if (!par) {
        erros.push(`${nome}(${v.assinatura}): sobrecarga do banco sem bloco vigente nas migrações`);
        continue;
      }
      if (par.corpo !== v.corpo) {
        erros.push(`${nome}(${v.assinatura}): corpo vigente no banco difere`);
        continue;
      }
      // atributos que decidem segurança: tem de bater com a migração vigente
      if (par.definer !== v.definer)
        erros.push(
          `${nome}: SECURITY ${v.definer ? "DEFINER" : "INVOKER"} no banco, a migração diz o contrário`,
        );
      if (par.searchPath !== v.searchPath)
        erros.push(
          `${nome}: search_path no banco "${v.searchPath}" x migração "${par.searchPath}"`,
        );
    }
    for (const b of blocos)
      if (!banco.some((v) => v.assinatura === b.assinatura))
        erros.push(`${nome}(${b.assinatura}): sobrecarga nas migrações que o banco não tem`);
  }
  // o outro sentido: função que as migrações criam (e não apagam) e que não
  // existe no banco = migração não aplicada
  const criadas = new Set();
  for (const f of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql"))) {
    const texto = readFileSync(join("supabase/migrations", f), "utf8").replace(/--[^\n]*/g, "");
    for (const m of texto.matchAll(
      /\bcreate\s+(?:or\s+replace\s+)?function\s+((?:public|private)\.)?"?([\w$]+)"?\s*\(/gi,
    )) {
      criadas.add(`${(m[1] ?? "public.").toLowerCase()}${m[2].toLowerCase()}`);
    }
  }
  for (const nome of criadas) {
    if (doBanco.has(nome)) continue;
    try {
      funcao(nome);
      erros.push(`${nome}: as migrações criam e o banco não tem (migração não aplicada?)`);
    } catch {
      // apagada por uma migração posterior: certo não existir
    }
  }
  const ok = erros.length === 0;
  console.log(
    `${ok ? "OK   " : "FALHA"} paridade de ${doBanco.size} funções (schema-brizu.ts x banco)`,
  );
  for (const e of erros.slice(0, 20)) console.log(`      ${e}`);
  resultados.push({ arquivo: "paridade", ok });
}

// ── paridade de políticas (RLS) e tabelas: migrações x banco aplicado ─────────
// O banco local não é recriado a cada rodada: aqui se prova que ele é o que as
// migrações produzem, no que decide acesso. As políticas finais (CREATE/DROP/
// ALTER ... RENAME de todas as migrações, na ordem) e as tabelas de public e
// private têm de bater com o banco. private.ambiente_local é a marca do PC.
if (!filtro || "paridade".includes(filtro)) {
  const MIGS = readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const textos = MIGS.map((f) =>
    readFileSync(join("supabase/migrations", f), "utf8").replace(/--[^\n]*/g, ""),
  );
  const nomeRe = String.raw`("(?:[^"]|"")+"|[\w$]+)`;
  const idRe = String.raw`(?:"?[\w$]+"?\.)?"?[\w$]+"?`;
  const limpaNome = (s) =>
    s.startsWith('"') ? s.slice(1, -1).replaceAll('""', '"') : s.toLowerCase();
  const qualifica = (t) => {
    const partes = t.replaceAll('"', "").toLowerCase().split(".");
    return partes.length === 1 ? `public.${partes[0]}` : partes.join(".");
  };

  const pol = new RegExp(
    String.raw`\b(create|drop)\s+policy\s+(?:if\s+exists\s+)?${nomeRe}\s+on\s+(${idRe})|\balter\s+policy\s+${nomeRe}\s+on\s+(${idRe})\s+rename\s+to\s+${nomeRe}`,
    "gi",
  );
  const politicas = new Set();
  for (const texto of textos) {
    for (const m of texto.matchAll(pol)) {
      if (m[1]) {
        const k = `${qualifica(m[3])}|${limpaNome(m[2])}`;
        if (m[1].toLowerCase() === "create") politicas.add(k);
        else politicas.delete(k);
      } else {
        politicas.delete(`${qualifica(m[5])}|${limpaNome(m[4])}`);
        politicas.add(`${qualifica(m[5])}|${limpaNome(m[6])}`);
      }
    }
  }
  const polBanco = new Set(
    consulta(`select schemaname || '.' || tablename || '|' || policyname from pg_policies
               where schemaname in ('public', 'private', 'storage')`)
      .split("\n")
      .filter(Boolean),
  );

  const cria = new RegExp(
    String.raw`\bcreate\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${idRe})`,
    "gi",
  );
  const apaga = new RegExp(
    String.raw`\bdrop\s+table\s+(?:if\s+exists\s+)?((?:${idRe})(?:\s*,\s*${idRe})*)`,
    "gi",
  );
  const renomeia = new RegExp(
    String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(${idRe})\s+rename\s+to\s+("?[\w$]+"?)`,
    "gi",
  );
  const tabelas = new Set();
  for (const texto of textos) {
    const ev = [];
    for (const m of texto.matchAll(cria)) ev.push([m.index, () => tabelas.add(qualifica(m[1]))]);
    for (const m of texto.matchAll(apaga))
      ev.push([m.index, () => m[1].split(",").forEach((t) => tabelas.delete(qualifica(t.trim())))]);
    for (const m of texto.matchAll(renomeia))
      ev.push([
        m.index,
        () => {
          const de = qualifica(m[1]);
          tabelas.delete(de);
          tabelas.add(`${de.split(".")[0]}.${m[2].replaceAll('"', "").toLowerCase()}`);
        },
      ]);
    for (const [, aplica] of ev.sort((a, b) => a[0] - b[0])) aplica();
  }
  const tabMig = new Set([...tabelas].filter((t) => /^(public|private)\./.test(t)));
  const tabBanco = new Set(
    consulta(`select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where c.relkind in ('r', 'p') and n.nspname in ('public', 'private')
                 and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')`)
      .split("\n")
      .filter(Boolean),
  );
  tabBanco.delete("private.ambiente_local");

  const erros = [
    ...[...politicas]
      .filter((k) => /^(public|private|storage)\./.test(k) && !polBanco.has(k))
      .map((k) => `política só nas migrações: ${k}`),
    ...[...polBanco].filter((k) => !politicas.has(k)).map((k) => `política só no banco: ${k}`),
    ...[...tabMig].filter((t) => !tabBanco.has(t)).map((t) => `tabela só nas migrações: ${t}`),
    ...[...tabBanco].filter((t) => !tabMig.has(t)).map((t) => `tabela só no banco: ${t}`),
  ];
  const ok = erros.length === 0;
  console.log(
    `${ok ? "OK   " : "FALHA"} paridade de ${polBanco.size} políticas e ${tabBanco.size} tabelas (migrações x banco)`,
  );
  for (const e of erros.slice(0, 20)) console.log(`      ${e}`);
  resultados.push({ arquivo: "paridade-politicas-tabelas", ok });
}

const falhas = resultados.filter((r) => !r.ok);
console.log(
  `\n${resultados.length - falhas.length}/${resultados.length} verificações ok` +
    (FORA.size ? ` (fora, por ser checagem de deploy em produção: ${[...FORA].join(", ")})` : ""),
);
trava.stdin.end();
process.exit(falhas.length ? 1 : 0);
