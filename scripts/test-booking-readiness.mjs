import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { trechoDoSchema } from "./db/trecho-do-schema.mjs";
import { ownedDockerProbe } from "./owned-docker-probe.mjs";

// This runner never accepts a database URL. SQL only reaches its own disposable
// PostgreSQL over docker exec, with networking and published ports disabled.
const image = "postgres:17@sha256:d74eeac9a635390a49bc21bd49fccd973de707e2a53a76ac49b552b8712ec46f";
const owner = ownedDockerProbe("barber-readiness-contract");
const { name, docker } = owner;
const report = { status: "RUNNING", cloud_connections: 0 };
function psqlAsync(input) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      [
        "exec",
        "-i",
        name,
        "psql",
        "-X",
        "-A",
        "-t",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-d",
        "booking_contract",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill(), 10_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`concurrent psql failed (${code}): ${stderr.slice(0, 500)}`));
    });
    child.stdin.end(input);
  });
}
try {
  owner.run([
    "-d",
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
    "POSTGRES_DB=booking_contract",
    image,
  ]);
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = spawnSync(
      "docker",
      ["exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "booking_contract"],
      { stdio: "ignore", timeout: 10000 },
    );
    if (result.status === 0) {
      ready = true;
      break;
    }
    await delay(100);
  }
  assert.ok(ready, "Disposable PostgreSQL did not become ready");
  // As funções vêm do schema inicial do Brizu (o código que vai para produção),
  // não mais das migrações antigas do Barber.
  const schema = (nome, pedido) => ({
    nome: `schema inicial: ${nome}`,
    sql: trechoDoSchema(pedido),
  });
  const files = [
    "tests/sql/booking-readiness-assignment-fixture.sql",
    schema("shop_ready_for_bookings", { funcoes: ["shop_ready_for_bookings"] }),
    "tests/sql/booking-readiness-assignment-assertions.sql",
    "tests/sql/booking-duration-fixture.sql",
    schema("dz23_validate_public_booking", { funcoes: ["dz23_validate_public_booking"] }),
    "tests/sql/booking-duration-assertions.sql",
    "tests/sql/evolution-operation-fixture.sql",
    schema("operações da Evolution", {
      tabelas: ["evolution_instance_operation_leases"],
      funcoes: [
        "claim_evolution_instance_operation",
        "finalize_evolution_instance_operation",
        "release_evolution_instance_operation",
        "capture_evolution_status_probe",
        "apply_evolution_status_probe",
        "switch_whatsapp_provider",
        "get_or_create_evolution_webhook_secret",
      ],
    }),
    "tests/sql/evolution-operation-assertions.sql",
  ];
  for (const file of files) {
    docker(
      [
        "exec",
        "-i",
        name,
        "psql",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-d",
        "booking_contract",
      ],
      { input: typeof file === "string" ? readFileSync(file, "utf8") : file.sql },
    );
  }

  const secretSql = `SELECT public.get_or_create_evolution_webhook_secret(
    '00000000-0000-4000-8000-000000000002');`;
  const firstSecret = psqlAsync(`BEGIN; ${secretSql} SELECT pg_sleep(1); COMMIT;`);
  await delay(100);
  const secondSecret = psqlAsync(secretSql);
  const [firstOutput, secondOutput] = await Promise.all([firstSecret, secondSecret]);
  const firstValue = firstOutput.match(/[0-9a-f]{48}/)?.[0];
  const secondValue = secondOutput.match(/[0-9a-f]{48}/)?.[0];
  assert.ok(firstValue, "First concurrent webhook secret was not returned");
  assert.equal(secondValue, firstValue, "Concurrent callers received different webhook secrets");

  Object.assign(report, {
    status: "PASS",
    contract: "booking_and_evolution_pg17",
    evolution_secret_concurrency: "same_persisted_value",
    files: files.map((file) => (typeof file === "string" ? file : file.nome)),
  });
} catch (error) {
  report.status = "FAIL";
  report.error = String(error.message).slice(0, 1000);
  process.exitCode = 1;
} finally {
  try {
    report.cleanup_verified = owner.cleanup();
  } catch (error) {
    report.status = "FAIL";
    report.cleanup_verified = false;
    report.cleanup_error = String(error.message).slice(0, 1000);
    process.exitCode = 1;
  }
  console.log(JSON.stringify(report));
}
