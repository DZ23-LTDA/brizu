#!/usr/bin/env bash
set -euo pipefail

container="${DZ23_BLOG_CONTAINER:-}"
proxy_config="${DZ23_BLOG_PROXY_CONFIG:-/data/coolify/proxy/dynamic/dz23-app.yaml}"

if [[ -z "$container" ]]; then
  if [[ ! -r "$proxy_config" ]]; then
    printf 'blog_cron_proxy_config_unavailable path=%s\n' "$proxy_config" >&2
    exit 1
  fi

  container="$(
    sed -nE "s|.*url: ['\"]?http://([^:'\"]+):3000.*|\1|p" "$proxy_config" \
      | head -n 1
  )"
fi

if [[ ! "$container" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
  printf 'blog_cron_invalid_container container=%s\n' "$container" >&2
  exit 1
fi

if ! state="$(docker inspect "$container" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' 2>/dev/null)"; then
  printf 'blog_cron_container_not_found container=%s\n' "$container" >&2
  exit 1
fi
if [[ "$state" != "healthy" && "$state" != "running" ]]; then
  printf 'blog_cron_container_unavailable container=%s state=%s\n' "$container" "$state" >&2
  exit 1
fi

docker exec -i "$container" bun - <<'BUN'
const secret = process.env.BLOG_CRON_SECRET;
if (!secret) throw new Error("BLOG_CRON_SECRET_missing");

const startedAt = Date.now();
const response = await fetch("http://127.0.0.1:3000/api/public/hooks/blog-cron", {
  method: "POST",
  headers: { authorization: `Bearer ${secret}` },
});
const raw = await response.text();
let body;
try {
  body = JSON.parse(raw);
} catch {
  body = null;
}

const generation = body?.data?.generation ?? [];
const failed = generation.filter((item) => item?.status === "FAILED");
console.log(JSON.stringify({
  ok: response.ok && body?.ok === true && failed.length === 0,
  status: response.status,
  elapsed_ms: Date.now() - startedAt,
  published_scheduled: body?.data?.published ?? null,
  generation,
}));

if (!response.ok || body?.ok !== true || failed.length > 0) process.exit(1);
BUN
