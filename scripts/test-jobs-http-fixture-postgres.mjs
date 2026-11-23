import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { ownedDockerProbe } from "./owned-docker-probe.mjs";

const owner = ownedDockerProbe("barber-jobs-http-fixture");
const report = {
  status: "FAIL",
  contract: "jobs_http_fixture_pg17",
  checks: [],
  cleanup: false,
  cloud_connections: 0,
};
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
];
const sql = (body) => owner.docker(sqlArgs, { input: body }).trim();
try {
  const extracted = spawnSync(
    "python",
    [
      "-c",
      "import sys; sys.path.insert(0, 'ops/cutover'); from barber_jobs_http_gate import fixture_sql; sys.stdout.reconfigure(encoding='utf-8'); print(fixture_sql()[0])",
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(extracted.status, 0, "fixture extraction failed");
  owner.run([
    "-d",
    "--pull",
    "never",
    "--network",
    "none",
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
    "postgres:17@sha256:d74eeac9a635390a49bc21bd49fccd973de707e2a53a76ac49b552b8712ec46f",
  ]);
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    const probe = spawnSync(
      "docker",
      ["exec", owner.name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
      { encoding: "utf8", timeout: 5000 },
    );
    if (probe.status === 0) {
      ready = true;
      break;
    }
    await delay(500);
  }
  assert.ok(ready, "database readiness");
  sql(extracted.stdout);
  report.checks.push("historical_sections_and_fixture_apply");
  assert.equal(
    sql("SET ROLE service_role; SELECT allowed FROM rate_limit_check('fixture',1,60);"),
    "t",
  );
  assert.equal(
    sql("SET ROLE service_role; SELECT allowed FROM rate_limit_check('fixture',1,60);"),
    "f",
  );
  report.checks.push("rate_limit_real_role_and_increment");
  assert.equal(sql("SET ROLE service_role; SELECT count(*) FROM claim_outbox_events(10);"), "0");
  report.checks.push("claim_rpc_callable_as_service_role");
  sql(
    "INSERT INTO appointments(id,shop_id,client_id,starts_at,status) VALUES ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',now(),'completed'); UPDATE appointments SET review_request_sent_at=now(); INSERT INTO idempotency_keys(key,scope,response_status) VALUES('fixture','fixture',202); UPDATE idempotency_keys SET response_status=200;",
  );
  report.checks.push("fault_triggers_do_not_break_normal_writes");
  sql("INSERT INTO qa_faults VALUES('appointment_update');");
  const fail = spawnSync("docker", sqlArgs, {
    input: "SET ROLE service_role; UPDATE appointments SET review_request_sent_at=NULL;",
    encoding: "utf8",
    timeout: 10000,
  });
  assert.notEqual(fail.status, 0);
  assert.equal(
    sql("SELECT count(*) FROM appointments WHERE review_request_sent_at IS NOT NULL;"),
    "1",
  );
  report.checks.push("fault_trigger_denies_write_and_preserves_state");
  report.status = "PASS";
} catch (error) {
  report.failure = error instanceof Error ? error.name : "Error";
} finally {
  try {
    report.cleanup = owner.cleanup();
  } catch {
    report.cleanup = false;
  }
  if (!report.cleanup) report.status = "FAIL";
  console.log(JSON.stringify(report));
  if (report.status !== "PASS") process.exitCode = 1;
}
