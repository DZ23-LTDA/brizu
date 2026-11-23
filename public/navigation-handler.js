// Imported by the generated service worker; keep independent from the app bundle.
const legacyRuntimeCaches = new Set(["html-nav", "static-assets", "images", "lovable-cdn"]);

self.addEventListener("activate", (event) => {
  // Retire only this app's former runtime caches. Preserve offline queues,
  // IndexedDB, push subscriptions and caches owned by other code.
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names.filter((name) => legacyRuntimeCaches.has(name)).map((name) => caches.delete(name)),
        ),
      ),
  );
});

function connectionUnavailable() {
  return new Response(
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Conexão indisponível — DZ23 Barber</title>
<style>
body{margin:0;background:#111827;color:#f9fafb;font:1rem/1.6 system-ui,sans-serif}
main{max-width:32rem;margin:12vh auto;padding:1.5rem}
h1{font-size:1.7rem;line-height:1.25}p{color:#d1d5db}
a{display:inline-flex;align-items:center;min-height:48px;padding:0 1.2rem;background:#fbbf24;color:#111827;border-radius:.5rem;font-weight:700;text-decoration:none}
a:focus-visible{outline:3px solid #f9fafb;outline-offset:4px}
</style></head><body><main><p>DZ23 Barber</p><h1>Não foi possível conectar</h1>
<p>Verifique sua conexão e tente novamente. Para proteger seus dados, não exibimos uma cópia antiga desta página.</p>
<a href="">Tentar novamente</a></main></body></html>`,
    {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (
    request.method !== "GET" ||
    request.mode !== "navigate" ||
    new URL(request.url).origin !== self.location.origin
  )
    return;

  event.respondWith(
    (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        // Preserve cookies, redirects and server authorization; bypass both SW
        // and HTTP caches even if an older server returned permissive headers.
        return await fetch(request, { cache: "no-store", signal: controller.signal });
      } catch {
        return connectionUnavailable();
      } finally {
        clearTimeout(timeout);
      }
    })(),
  );
});
