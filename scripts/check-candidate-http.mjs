import assert from "node:assert/strict";

const origin = new URL(process.argv[2] || "http://127.0.0.1:3000");
assert.ok(["http:", "https:"].includes(origin.protocol));
assert.ok(!origin.username && !origin.password && !origin.search && !origin.hash);
assert.equal(origin.pathname, "/", "Use a base origin without a path");

async function request(path) {
  let url = new URL(path, origin);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      assert.ok(location, `${path}: redirect without location`);
      url = new URL(location, url);
      assert.equal(url.origin, origin.origin, `${path}: redirect left the candidate`);
      continue;
    }
    return response;
  }
  throw new Error(`${path}: too many redirects`);
}

const results = [];
for (const path of [
  "/api/public/live",
  "/api/public/ready",
  "/",
  "/login",
  "/planos",
  "/sou-cliente",
  "/blog",
]) {
  const response = await request(path);
  assert.equal(response.status, 200, `${path}: candidate must serve HTTP 200 after redirects`);
  if (path.startsWith("/api/public/")) {
    const body = await response.json();
    assert.equal(body.status, "ok", `${path}: health must be ok`);
    assert.equal(body.checks?.app?.ok, true);
    if (path.endsWith("/ready")) assert.equal(body.checks?.supabase?.ok, true);
  } else {
    assert.match(response.headers.get("content-type") || "", /text\/html/);
    const html = await response.text();
    assert.ok(html.length > 100, `${path}: unexpected empty HTML`);
  }
  results.push({ path, status: response.status });
}
console.log(
  JSON.stringify({
    status: "pass_candidate_http",
    results,
    scope: "Public HTTP only; authenticated journeys and RLS remain separate gates",
  }),
);
