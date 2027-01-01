/**
 * Teste REAL de concorrência do assistente /configurar contra o Postgres local
 * (contêiner brizu-supabase-db). Não grava nada: as duas sessões terminam em
 * ROLLBACK.
 *
 * Cenário (impasse/deadlock): a sessão A imita complete_barber_onboarding
 * (pega o lock 'barber-onboarding:<loja>', espera 3 s e trava a linha da loja);
 * a sessão B chama brizu_assistente_publicar no meio. As duas têm de terminar,
 * sem "deadlock detected", e B tem de publicar (a loja escolhida está pronta).
 *
 * Uso: npm run test:assistente-concorrencia
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { alvoDoBanco } from "./db/alvo-do-banco.mjs";

const CONTAINER = alvoDoBanco();

function psqlSync(sql) {
  const r = spawnSync(
    "docker",
    ["exec", "-i", CONTAINER, "psql", "-X", "-A", "-t", "-q", "-U", "postgres", "-d", "postgres"],
    { input: sql, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`psql falhou: ${r.stderr}`);
  return r.stdout.trim();
}

function psqlAsync(sql, limiteMs) {
  return new Promise((resolve) => {
    const filho = spawn(
      "docker",
      ["exec", "-i", CONTAINER, "psql", "-X", "-A", "-t", "-U", "postgres", "-d", "postgres"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let saida = "";
    const timer = setTimeout(() => filho.kill(), limiteMs);
    filho.stdout.on("data", (c) => (saida += c));
    filho.stderr.on("data", (c) => (saida += c));
    filho.on("close", (codigo) => {
      clearTimeout(timer);
      resolve({ codigo, saida });
    });
    filho.stdin.end(sql);
  });
}

// Uma loja pronta (só falta, no máximo, ligar o agendamento) e o dono dela.
const linha = psqlSync(`
  select s.id || '|' || s.owner_id
  from public.shops s, public.shop_ready_for_bookings(s.id) r
  where s.business_type = 'barbearia'
    and coalesce(array_remove(r.missing, 'bookings_disabled'), '{}') = '{}'
  limit 1;
`);
assert.ok(linha, "nenhuma loja pronta no banco local para o teste");
const [loja, dono] = linha.split("|");

const antes = psqlSync(
  `select bookings_enabled::text || '|' || marketplace_visible::text from public.shops where id = '${loja}';`,
);

/** A imita complete_barber_onboarding: 'barber-onboarding' e DEPOIS a linha da loja. */
function sessaoComoConclusao() {
  return psqlAsync(
    `begin;
     select pg_advisory_xact_lock(hashtextextended('barber-onboarding:' || '${loja}', 0));
     select pg_sleep(3);
     select 1 from public.shops where id = '${loja}' for update;
     select 'A_OK';
     rollback;`,
    20_000,
  );
}

// 1) CONTROLE: a ordem ANTIGA da publicação (linha da loja e DEPOIS
//    'barber-onboarding') contra a conclusão forma um ciclo: o Postgres TEM de
//    acusar deadlock. Prova que o teste enxerga o problema.
{
  const a = sessaoComoConclusao();
  await new Promise((r) => setTimeout(r, 1000));
  const bAntiga = psqlAsync(
    `begin;
     select 1 from public.shops where id = '${loja}' for update;
     select pg_advisory_xact_lock(hashtextextended('barber-onboarding:' || '${loja}', 0));
     select 'B_ANTIGA_OK';
     rollback;`,
    20_000,
  );
  const [ra, rb] = await Promise.all([a, bAntiga]);
  assert.match(ra.saida + rb.saida, /deadlock detected/i, "o controle deveria causar deadlock");
}

// 2) A ordem NOVA (brizu_assistente_publicar) contra a conclusão: sem ciclo.
const sessaoA = sessaoComoConclusao();
await new Promise((r) => setTimeout(r, 1000));
const sessaoB = psqlAsync(
  `begin;
   set local role authenticated;
   select set_config('request.jwt.claims', '{"sub":"${dono}","role":"authenticated"}', true);
   select 'B_' || public.brizu_assistente_publicar('${loja}')::text;
   rollback;`,
  20_000,
);

const [a, b] = await Promise.all([sessaoA, sessaoB]);
assert.equal(a.codigo, 0, `sessão A saiu com erro: ${a.saida}`);
assert.equal(b.codigo, 0, `sessão B saiu com erro: ${b.saida}`);
assert.doesNotMatch(a.saida + b.saida, /deadlock detected/i, "houve impasse (deadlock)");
assert.match(a.saida, /A_OK/, `sessão A não terminou: ${a.saida}`);
assert.match(b.saida, /B_\{"ligado": true/, `sessão B não publicou: ${b.saida}`);

// 3) Tudo foi desfeito (ROLLBACK): a loja ficou como estava.
const depois = psqlSync(
  `select bookings_enabled::text || '|' || marketplace_visible::text from public.shops where id = '${loja}';`,
);
assert.equal(depois, antes, "o teste alterou a loja");
console.log(
  JSON.stringify({
    status: "OK",
    loja,
    controle: "ordem antiga causou deadlock (detectado)",
    novaOrdem: "sem deadlock, publicou",
    dados: "inalterados",
  }),
);
