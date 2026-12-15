#!/usr/bin/env node
// Real Chromium lifecycle test of the production SW, using synthetic HTTP data.
// This verifies cache isolation, not application authentication or database RLS.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp } from "node:fs/promises";
import { extname, resolve, sep, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, expect } from "@playwright/test";

const publicRoot = resolve(".output/public");
const sw = await readFile(join(publicRoot, "sw.js"), "utf8");
assert.ok(sw.includes("navigation-handler.js"), "Build must include the private navigation policy");
assert.ok(sw.includes("push-handler.js"), "Push handler must remain installed");
assert.ok(!sw.includes('cacheName:"html-nav"'), "Legacy runtime route must not remain");
const evidence = process.argv[2]
  ? resolve(process.argv[2])
  : await mkdtemp(join(tmpdir(), "barber-sw-"));
let upgrade = false;
let requests = 0;
const legacy = `self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)));});`;
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/sw.js" && !upgrade) {
      response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
      response.end(legacy);
    } else if (["/", "/admin", "/api/qa-denied"].includes(url.pathname)) {
      requests += 1;
      const tenant = request.headers.cookie?.includes("qa_session=B")
        ? "QA_TENANT_B"
        : "QA_TENANT_A";
      response.writeHead(url.pathname === "/api/qa-denied" ? 403 : 200, {
        "Content-Type": "text/html",
        "Cache-Control": "private, max-age=3600",
      });
      response.end(
        `<!doctype html><html lang="pt-BR"><title>Barber synthetic cache QA</title><body><h1>${tenant}</h1></body></html>`,
      );
    } else if (url.pathname === "/private-photo.png") {
      response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      response.end(await readFile(join(publicRoot, "brand/icon-192.png")));
    } else {
      const path = resolve(publicRoot, `.${decodeURIComponent(url.pathname)}`);
      if (!path.startsWith(publicRoot + sep)) throw new Error("Outside static root");
      const file = await readFile(path);
      response.writeHead(200, {
        "Content-Type": types[extname(path)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      });
      response.end(file);
    }
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const checks = [];
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    locale: "pt-BR",
    serviceWorkers: "allow",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await page.evaluate(async () => {
    const cache = await caches.open("html-nav");
    await cache.put(
      "/admin",
      new Response("<!doctype html><h1>QA_OLD_PRIVATE_DATA</h1>", {
        headers: { "Content-Type": "text/html" },
      }),
    );
    for (const name of ["images", "static-assets", "lovable-cdn", "unrelated-cache"]) {
      const entry = await caches.open(name);
      await entry.put("/qa-marker", new Response("preserve-unrelated"));
    }
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("qa-offline-outbox", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("queue");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("queue", "readwrite");
        transaction.objectStore("queue").put("pending-qa", "marker");
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
      };
    });
  });
  await context.setOffline(true);
  await page.goto(`${origin}/admin`);
  assert.equal(await page.locator("h1").textContent(), "QA_OLD_PRIVATE_DATA");
  checks.push("legacy-cache reproduction with synthetic data");
  await context.setOffline(false);
  upgrade = true;
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const changed = new Promise((resolve) =>
      navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }),
    );
    await registration.update();
    await changed;
  });
  // controllerchange can precede completion of the activate waitUntil promises.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const names = await caches.keys();
          return (
            navigator.serviceWorker.controller?.state === "activated" &&
            names.some((name) => name.startsWith("dz23-barber-precache")) &&
            !names.some((name) =>
              ["html-nav", "images", "static-assets", "lovable-cdn"].includes(name),
            )
          );
        }),
      { timeout: 30_000, message: "New worker activated and legacy cache cleanup completed" },
    )
    .toBe(true);
  const remaining = await page.evaluate(() => caches.keys());
  for (const name of ["html-nav", "images", "static-assets", "lovable-cdn"])
    assert.ok(!remaining.includes(name), `Legacy cache still present after activation: ${name}`);
  assert.ok(remaining.includes("unrelated-cache"));
  assert.ok(remaining.some((name) => name.startsWith("dz23-barber-precache")));
  checks.push("real generated SW upgrade and scoped legacy cleanup");
  await context.addCookies([{ name: "qa_session", value: "A", url: origin }]);
  await page.goto(`${origin}/admin`);
  assert.equal(await page.locator("h1").textContent(), "QA_TENANT_A");
  const beforeSwitch = requests;
  await context.addCookies([{ name: "qa_session", value: "B", url: origin }]);
  await page.reload();
  assert.equal(await page.locator("h1").textContent(), "QA_TENANT_B");
  assert.ok(requests > beforeSwitch);
  checks.push("session switch bypasses both SW and permissive HTTP cache");
  const denied = await page.goto(`${origin}/api/qa-denied`);
  assert.equal(denied.status(), 403);
  await page.goto(`${origin}/admin`);
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = resolve;
      image.onerror = reject;
      image.src = "/private-photo.png";
      document.body.append(image);
    });
    const names = await caches.keys();
    for (const name of names) {
      const keys = await (await caches.open(name)).keys();
      if (
        keys.some((key) =>
          ["/admin", "/private-photo.png", "/api/qa-denied"].includes(new URL(key.url).pathname),
        )
      )
        throw new Error("Private response cached");
    }
  });
  checks.push("authorization status preserved; private HTML and image absent from CacheStorage");
  await context.setOffline(true);
  const asset = await page.evaluate(async () => (await fetch("/brand/icon-192.png")).status);
  assert.equal(asset, 200);
  checks.push("public build asset remains available offline");
  const offline = await page.reload();
  assert.equal(offline.status(), 503);
  assert.equal(await page.title(), "Sem conexão — Brizu");
  assert.ok(!(await page.content()).includes("QA_TENANT"));
  assert.ok(!(await page.content()).includes("QA_OLD_PRIVATE_DATA"));
  assert.equal(await page.locator("h1").textContent(), "Sem conexão com a internet");
  await page.screenshot({ path: join(evidence, "offline-desktop.png") });
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Tentar novamente");
  await page.screenshot({ path: join(evidence, "offline-mobile.png") });
  checks.push("offline 503, no stale data, desktop/mobile layout and keyboard retry");
  // a conexão volta: a própria página offline abre a tela de verdade (evento "online")
  await context.setOffline(false);
  await page.waitForURL(`${origin}/admin`);
  await page.getByRole("heading", { name: "QA_TENANT_B" }).waitFor();
  const outbox = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("qa-offline-outbox", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const read = db.transaction("queue").objectStore("queue").get("marker");
          read.onsuccess = () => {
            db.close();
            resolve(read.result);
          };
          read.onerror = () => reject(read.error);
        };
      }),
  );
  assert.equal(outbox, "pending-qa");
  assert.deepEqual(errors, []);
  checks.push(
    "reconnect reaches current session by itself; offline IndexedDB preserved; no page exceptions",
  );
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        scope: "generated service worker with synthetic HTTP sessions; not application Auth/RLS",
        browser: await browser.version(),
        origin,
        checks,
        screenshots: evidence,
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
