import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { trechoDoSchema } from "./db/trecho-do-schema.mjs";
import { ownedDockerProbe } from "./owned-docker-probe.mjs";

const owner = ownedDockerProbe("barber-delivery-contract");
const image = "postgres:17@sha256:d74eeac9a635390a49bc21bd49fccd973de707e2a53a76ac49b552b8712ec46f";
const report = {
  status: "FAIL",
  contract: "appointment_delivery_pg17_local",
  cloud_connections: 0,
  provider_calls: 0,
  checks: [],
};
// Tabela como está no schema inicial do Brizu (antes: migração antiga quest216).
// Sem as permissões: este teste não cria os papéis do Supabase.
const ddl = trechoDoSchema({ tabelas: ["idempotency_keys"], permissoes: false });
const recovery = readFileSync("docs/deploy/appointment_delivery_recovery.sql", "utf8").replace(
  /^\uFEFF/,
  "",
);
const shop = "10000000-0000-0000-0000-000000000001";
const other = "10000000-0000-0000-0000-000000000002";
const appointment = "20000000-0000-0000-0000-000000000001";
const key = `barber-appointment-delivery:v1:${shop}:${appointment}:review`;
const sqlArgs = [
  "exec",
  "-i",
  owner.name,
  "psql",
  "-X",
  "-qAt",
  "-v",
  "ON_ERROR_STOP=1",
  "-h",
  "127.0.0.1",
  "-U",
  "postgres",
  "-d",
  "delivery_contract",
];
const sql = (input) => owner.docker(sqlArgs, { input }).trim();
const check = (name, condition) => {
  assert.ok(condition, name);
  report.checks.push(name);
};
const invokeRecovery = (resolution, overrides = {}) => {
  const settings = {
    shop,
    appointment,
    kind: "review",
    resolution,
    proof: "audit/synthetic-evidence",
    ...overrides,
  };
  return (
    Object.entries(settings)
      .map(([name, value]) => `SET dz23.delivery_${name} = '${value}';`)
      .join("\n") +
    "\n" +
    recovery
  );
};
const fails = (input) =>
  spawnSync("docker", sqlArgs, { input, encoding: "utf8", timeout: 10000 }).status !== 0;
async function concurrentSql(input) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", sqlArgs, { stdio: ["pipe", "pipe", "pipe"] });
    let error = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("SQL concurrency timeout"));
    }, 10000);
    child.stdout.resume();
    child.stderr.on("data", (chunk) => {
      error += chunk;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, error });
    });
    child.stdin.end(input);
  });
}
try {
  assert.ok(ddl, "idempotency_keys DDL not found in the Brizu initial schema");
  owner.run([
    "-d",
    "--pull",
    "never",
    "--network",
    "none",
    "--restart",
    "no",
    "--memory",
    "256m",
    "--memory-swap",
    "256m",
    "--cpus",
    "0.5",
    "--pids-limit",
    "128",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=delivery_contract",
    image,
  ]);
  let ready = false;
  for (let count = 0; count < 100; count++) {
    if (
      spawnSync(
        "docker",
        [
          "exec",
          owner.name,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          "delivery_contract",
        ],
        { stdio: "ignore", timeout: 5000 },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await delay(100);
  }
  assert.ok(ready, "Disposable PG did not start");
  sql(
    `${ddl}\nCREATE TABLE public.appointments(id uuid PRIMARY KEY, shop_id uuid NOT NULL, review_request_sent_at timestamptz, confirmation_sent_at timestamptz, reminder_24h_sent_at timestamptz, reminder_2h_sent_at timestamptz); INSERT INTO public.appointments(id,shop_id) VALUES('${appointment}','${shop}');`,
  );
  check(
    "historical_primary_key_is_key",
    sql(
      "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.idempotency_keys'::regclass AND contype='p'",
    ) === "PRIMARY KEY (key)",
  );
  const insert = `INSERT INTO public.idempotency_keys(key,scope,expires_at,response_status,response_body) VALUES('${key}','barber_appointment_delivery_v1','infinity',202,'{"state":"processing","kind":"review"}');`;
  const race = await Promise.all([
    concurrentSql(`BEGIN; ${insert} SELECT pg_sleep(0.15); COMMIT;`),
    concurrentSql(`BEGIN; ${insert} SELECT pg_sleep(0.15); COMMIT;`),
  ]);
  check(
    "two_sessions_one_claim_winner",
    race.filter((result) => result.code === 0).length === 1 &&
      race.some((result) => result.error.includes("duplicate key")),
  );
  sql(
    `INSERT INTO public.idempotency_keys(key,scope,expires_at,response_status) VALUES('old-complete','synthetic',now()-interval '40 days',200); UPDATE public.idempotency_keys SET created_at=now()-interval '40 days'; DELETE FROM public.idempotency_keys WHERE expires_at < now(); DELETE FROM public.idempotency_keys WHERE created_at < now()-interval '30 days' AND expires_at < now() AND response_status IS NOT NULL;`,
  );
  check(
    "both_cleanup_predicates_preserve_infinite_claim",
    sql("SELECT count(*) FROM public.idempotency_keys") === "1",
  );
  const recentKey = `barber-appointment-delivery:v1:${shop}:${appointment}:confirmation`;
  sql(
    `INSERT INTO public.idempotency_keys(key,scope,expires_at,response_status,response_body) VALUES('${recentKey}','barber_appointment_delivery_v1','infinity',202,'{"state":"processing","kind":"confirmation"}');`,
  );
  check(
    "recent_processing_claim_is_refused",
    fails(invokeRecovery("confirmed_not_dispatched", { kind: "confirmation" })) &&
      fails(invokeRecovery("confirmed_sent", { kind: "confirmation" })) &&
      sql(
        `SELECT response_body->>'state' FROM public.idempotency_keys WHERE key='${recentKey}'`,
      ) === "processing",
  );
  sql(`DELETE FROM public.idempotency_keys WHERE key='${recentKey}';`);
  check(
    "foreign_shop_cannot_resolve",
    fails(invokeRecovery("confirmed_sent", { shop: other })) &&
      sql(`SELECT response_body->>'state' FROM public.idempotency_keys WHERE key='${key}'`) ===
        "processing",
  );
  check("proof_reference_required", fails(invokeRecovery("confirmed_sent", { proof: "" })));
  sql(
    "CREATE FUNCTION reject_marker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic marker failure'; END $$; CREATE TRIGGER reject_marker BEFORE UPDATE ON public.appointments FOR EACH ROW EXECUTE FUNCTION reject_marker();",
  );
  check(
    "marker_failure_rolls_back_claim_resolution",
    fails(invokeRecovery("confirmed_sent")) &&
      sql(`SELECT response_body->>'state' FROM public.idempotency_keys WHERE key='${key}'`) ===
        "processing",
  );
  sql("DROP TRIGGER reject_marker ON public.appointments;");
  sql(invokeRecovery("confirmed_sent"));
  check(
    "confirmed_delivery_updates_marker_and_receipt",
    sql(
      `SELECT (a.review_request_sent_at IS NOT NULL AND i.response_status=200 AND i.response_body->>'state'='sent')::text FROM public.appointments a CROSS JOIN public.idempotency_keys i WHERE i.key='${key}'`,
    ) === "true",
  );
  check("completed_claim_cannot_be_released", fails(invokeRecovery("confirmed_not_dispatched")));
  sql(
    `UPDATE public.appointments SET review_request_sent_at=NULL; UPDATE public.idempotency_keys SET response_status=202,response_body='{"state":"provider_acknowledged"}' WHERE key='${key}';`,
  );
  check(
    "provider_acknowledged_cannot_be_released",
    fails(invokeRecovery("confirmed_not_dispatched")),
  );
  sql(
    `UPDATE public.idempotency_keys SET response_status=409,response_body='{"state":"delivery_uncertain"}' WHERE key='${key}'; INSERT INTO public.idempotency_keys(key,scope,expires_at,response_status,response_body) VALUES('unrelated-pending','barber_appointment_delivery_v1','infinity',202,'{"state":"processing"}');`,
  );
  sql(invokeRecovery("confirmed_not_dispatched"));
  check(
    "confirmed_non_dispatch_releases_only_exact_claim",
    sql(
      "SELECT string_agg(key,',') FROM public.idempotency_keys WHERE scope='barber_appointment_delivery_v1'",
    ) === "unrelated-pending" &&
      sql("SELECT (review_request_sent_at IS NULL)::text FROM public.appointments") === "true",
  );
  check(
    "release_preserves_resolution_receipt",
    sql(
      "SELECT count(*) FROM public.idempotency_keys WHERE scope='barber_appointment_delivery_recovery_v1' AND response_body->>'proof_ref'='audit/synthetic-evidence' AND response_body->>'state'='released' AND expires_at='infinity'",
    ) === "1",
  );
  report.recovery_sha256 = createHash("sha256").update(recovery).digest("hex");
  report.historical_table_ddl_sha256 = createHash("sha256").update(ddl).digest("hex");
  report.status = "PASS";
} catch (error) {
  report.error = String(error.message).slice(0, 1000);
  process.exitCode = 1;
} finally {
  try {
    report.cleanup_verified = owner.cleanup();
  } catch (error) {
    report.status = "FAIL";
    report.cleanup_verified = false;
    report.cleanup_error = String(error.message).slice(0, 300);
    process.exitCode = 1;
  }
  console.log(JSON.stringify(report));
}
