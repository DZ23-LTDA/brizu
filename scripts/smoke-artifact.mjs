import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const entry = resolve(".output/server/index.mjs");
assert(existsSync(entry), "Run npm run build:container before artifact smoke");
const nitro = JSON.parse(readFileSync(resolve(".output/nitro.json"), "utf8"));
assert.equal(nitro.preset, "node-server", "Artifact must use the node-server preset");

const origin = "http://127.0.0.1:39232";
const server = spawn(process.execPath, [entry], {
  // sem banco de propósito: a válvula de teste (M10-A, A4) deixa a partida subir
  env: {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: "39232",
    BRIZU_TESTE_SEM_BANCO: "1",
  },
  stdio: ["ignore", "ignore", "pipe"],
});
let serverError = "";
server.stderr.on("data", (data) => {
  serverError = (serverError + data.toString()).slice(-4000);
});
const closed = new Promise((resolveClosed, reject) => {
  server.once("error", reject);
  server.once("close", resolveClosed);
});
const fetchPath = (path, init = {}) => {
  const url = new URL(path, origin);
  assert.equal(url.origin, origin, "Smoke must stay on the isolated artifact");
  return fetch(url, { redirect: "error", signal: AbortSignal.timeout(7000), ...init });
};

try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error(`Artifact exited before startup: ${serverError}`);
    try {
      const response = await fetchPath("/robots.txt");
      await response.body?.cancel();
      ready = response.status === 200;
    } catch {
      /* Startup only; bounded below. */
    }
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready, `Artifact did not start: ${serverError}`);

  const live = await fetchPath("/api/public/live");
  assert.equal(live.status, 200, "Serving process must be live without external dependencies");
  assert.equal((await live.json()).checks?.app?.ok, true);

  for (const path of ["/api/public/ready", "/api/public/health"]) {
    const readiness = await fetchPath(path);
    const state = await readiness.json();
    assert.equal(readiness.status, 503, "No credentials must not report readiness");
    assert.equal(state.status, "degraded");
    assert.equal(state.checks?.supabase?.detail, "missing-required-runtime-config");
    assert.equal(state.modo, "teste-sem-banco-nunca-em-producao", "/health marca a válvula");
  }

  const manifests = [];
  for (const path of ["/manifest-site.json", "/manifest.webmanifest"]) {
    const response = await fetchPath(path);
    assert.equal(response.status, 200, path);
    const manifest = await response.json();
    assert.equal(manifest.name, "Brizu — beleza, estética e bem-estar");
    assert.equal(manifest.lang, "pt-BR");
    assert.equal(manifest.start_url, "/");
    assert.ok(manifest.icons.length >= 2);
    manifests.push(manifest);
  }
  assert.deepEqual(manifests[0], manifests[1]);
  for (const icon of manifests[0].icons) {
    const response = await fetchPath(icon.src);
    assert.equal(response.status, 200, icon.src);
    assert.match(response.headers.get("content-type") ?? "", /^image\//);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }
  for (const [path, type] of [
    ["/sw.js", /javascript/],
    ["/robots.txt", /text\/plain/],
    ["/favicon.ico", /image\//],
  ]) {
    const response = await fetchPath(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type") ?? "", type);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }

  for (const path of [
    "/",
    "/funcionalidades",
    "/planos",
    "/ajuda",
    "/termos",
    "/politica",
    "/lgpd",
    "/login",
  ]) {
    const response = await fetchPath(path, {
      headers: { "x-forwarded-host": "brizu.com.br" },
    });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/);
    // o host canônico é indexável: nenhum noindex pelo cabeçalho (src/server.ts)
    assert.equal(response.headers.get("x-robots-tag"), null, `${path} sem X-Robots-Tag`);
    const html = await response.text();
    assert.match(html, /<h1\b/, `${path} must render its public heading`);
  }

  const publicLayout = await fetchPath("/ajuda", {
    headers: { "x-forwarded-host": "brizu.com.br" },
  });
  assert.match(await publicLayout.text(), /flex-1 pt-32 sm:pt-36/);

  // fora do host canônico, o próprio servidor manda noindex
  const naoCanonico = await fetchPath("/planos");
  assert.equal(naoCanonico.headers.get("x-robots-tag"), "noindex, nofollow");
  await naoCanonico.arrayBuffer();

  const wwwRedirect = await fetchPath("/blog/artigo?pagina=2", {
    redirect: "manual",
    headers: { "x-forwarded-host": "www.brizu.com.br" },
  });
  assert.equal(wwwRedirect.status, 308);
  assert.equal(wwwRedirect.headers.get("location"), "https://brizu.com.br/blog/artigo?pagina=2");
  console.log(
    JSON.stringify({
      status: "pass_static_artifact_smoke",
      liveness: "200 local-only",
      readiness_without_credentials: "503 missing-required-runtime-config",
      manifests: "Barber identities match",
      public_pages: "8 SSR pages with headings",
      canonical_redirect: "308 preserves path and query",
      noindex_outside_canonical_host: "X-Robots-Tag only off brizu.com.br",
      remote_calls: 0,
      scope: "Static artifact only; no authenticated journey or database proof",
    }),
  );
} finally {
  server.kill("SIGTERM");
  const forced = setTimeout(() => server.kill("SIGKILL"), 5000);
  try {
    await closed;
  } finally {
    clearTimeout(forced);
  }
}
