import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import { ownedDockerProbe } from "./owned-docker-probe.mjs";
const image = process.argv[2];
const expectedArch = process.env.EXPECTED_IMAGE_ARCH || "arm64";
const owner = ownedDockerProbe("barber-image-smoke");
const { name, docker } = owner;
const report = { status: "RUNNING", image, architecture: expectedArch };

const probe = `
import assert from 'node:assert/strict';
const request = path => fetch('http://127.0.0.1:3000'+path, {redirect:'error',signal:AbortSignal.timeout(12000)});
const live=await request('/api/public/live'); assert.equal(live.status,200); assert.equal((await live.json()).checks.app.ok,true);
for(const path of ['/api/public/ready','/api/public/health']) {
 const r=await request(path); const body=await r.json(); assert.equal(r.status,503); assert.equal(body.checks.supabase.ok,false);
}
const manifests=[];
for(const path of ['/manifest-site.json','/manifest.webmanifest']) {
 const r=await request(path); assert.equal(r.status,200); const body=await r.json(); assert.equal(body.name,'Brizu — beleza, estética e bem-estar'); assert.equal(body.lang,'pt-BR'); assert.equal(body.start_url,'/'); assert.ok(body.icons.length>=2); manifests.push(body);
}
assert.deepEqual(manifests[0],manifests[1]);
for(const icon of manifests[0].icons) {
 assert.ok(icon.src.startsWith('/')&&!icon.src.startsWith('//'));
 const r=await request(icon.src); assert.equal(r.status,200); assert.match(r.headers.get('content-type')??'',/^image\\//); assert.ok((await r.arrayBuffer()).byteLength>0);
}
for(const [path,type] of [['/sw.js',/javascript/],['/robots.txt',/text\\/plain/],['/favicon.ico',/image\\//]]) {
 const r=await request(path); assert.equal(r.status,200); assert.match(r.headers.get('content-type')??'',type); assert.ok((await r.arrayBuffer()).byteLength>0);
}
console.log(JSON.stringify({status:'pass_container_smoke',liveness:200,readiness_offline:503,remote_calls:0}));
`;

try {
  assert.ok(image && !image.startsWith("-"), "Usage: node scripts/smoke-container.mjs IMAGE");
  const [info] = JSON.parse(docker(["image", "inspect", image]));
  assert.equal(info.Architecture, expectedArch, "Image architecture must match the target");
  assert.ok(
    info.Config.User && !["0", "root"].includes(info.Config.User.split(":")[0]),
    "Image must use a non-root user",
  );
  if (process.env.EXPECTED_REVISION)
    assert.equal(
      info.Config.Labels?.["org.opencontainers.image.revision"],
      process.env.EXPECTED_REVISION,
    );
  if (process.env.EXPECTED_VERSION)
    assert.equal(
      info.Config.Labels?.["org.opencontainers.image.version"],
      process.env.EXPECTED_VERSION,
    );
  owner.run([
    "-d",
    "--network",
    "none",
    "--restart",
    "no",
    "--memory",
    "768m",
    "--memory-swap",
    "768m",
    "--cpus",
    "0.5",
    "--pids-limit",
    "128",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=64m",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    image,
  ]);
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    const result = spawnSync(
      "docker",
      [
        "exec",
        name,
        "node",
        "-e",
        "fetch('http://127.0.0.1:3000/api/public/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
      ],
      { stdio: "ignore", timeout: 15000 },
    );
    if (result.status === 0) {
      ready = true;
      break;
    }
    await delay(100);
  }
  assert.ok(ready, "Image did not start");
  const [container] = JSON.parse(docker(["inspect", name]));
  assert.deepEqual(container.HostConfig.PortBindings, {});
  assert.equal(container.HostConfig.NetworkMode, "none");
  assert.equal(container.HostConfig.ReadonlyRootfs, true);
  assert.notEqual(docker(["exec", name, "id", "-u"]).trim(), "0", "Runtime must not run as root");
  const result = docker(["exec", "-i", name, "node", "--input-type=module"], { input: probe });
  Object.assign(report, {
    status: "PASS",
    checks: JSON.parse(result),
    image_id: info.Id,
    architecture: info.Architecture,
    revision: info.Config.Labels?.["org.opencontainers.image.revision"] ?? null,
    version: info.Config.Labels?.["org.opencontainers.image.version"] ?? null,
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
