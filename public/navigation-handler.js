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

/*
 * Página de "sem conexão". Fica no próprio service worker (nunca é cópia de uma
 * página do app, então não carrega dado de ninguém) e acompanha o tema do
 * aparelho. "Tentar novamente" é um link para a mesma URL (com a consulta
 * intacta): funciona até sem JavaScript. O script só acrescenta o que um app faz:
 * quando a conexão volta, abre a página sozinho e avisa por texto (role=status).
 * O CSP libera apenas este script, pelo hash do texto exato.
 *
 * Quando a rede volta no meio de uma navegação, o evento "online" pode passar ANTES
 * de esta página existir (a página nova é montada depois da falha). Por isso, se ela
 * já abre com o aparelho online, tenta sozinha depois de um instante, no máximo 3 vezes
 * em sequência (sessionStorage). O limite evita recarregar sem fim quando o Wi-Fi
 * está conectado mas sem internet. O teto vale só para essas tentativas automáticas:
 * o evento "online" é um sinal real do aparelho (a rede voltou de fato), e a página
 * nova não recebe outro "online" sem uma nova queda e volta da rede.
 */
const OFFLINE_SCRIPT = `(function(){var s=document.getElementById("st"),relogio=null,abrindo=false;
function abrir(aviso){if(abrindo)return;abrindo=true;clearTimeout(relogio);s.textContent=aviso;location.reload();}
document.getElementById("r").addEventListener("click",function(){clearTimeout(relogio);s.textContent="Tentando conectar…";});
window.addEventListener("online",function(){try{sessionStorage.removeItem("brizu-sem-rede");}catch(e){}abrir("A conexão voltou. Abrindo a página…");});
if(navigator.onLine){try{var g=JSON.parse(sessionStorage.getItem("brizu-sem-rede")||"null"),agora=Date.now();if(!g||agora-g.t>60000)g={n:0,t:agora};if(g.n<3){g.n++;g.t=agora;sessionStorage.setItem("brizu-sem-rede",JSON.stringify(g));s.textContent="Tentando de novo sozinho…";relogio=setTimeout(function(){abrir("Tentando de novo sozinho…");},1500);}}catch(e){}}else{try{sessionStorage.removeItem("brizu-sem-rede");}catch(e){}}
})();`;

const OFFLINE_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#F7F4EF" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0E1320" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex">
<title>Sem conexão — Brizu</title>
<style>
:root{--fundo:#F7F4EF;--texto:#141B2D;--suave:#4B5563;--botao:#141B2D;--botao-texto:#F7F4EF;--foco:#141B2D}
@media (prefers-color-scheme:dark){:root{--fundo:#0E1320;--texto:#F7F4EF;--suave:#C5CAD6;--botao:#F7F4EF;--botao-texto:#141B2D;--foco:#F7F4EF}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:var(--fundo);color:var(--texto);font:1rem/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
main{width:100%;max-width:26rem;padding:2rem 1.5rem;text-align:center}
img{width:72px;height:72px;border-radius:18px}
h1{margin:1.25rem 0 .5rem;font-size:1.6rem;line-height:1.25}
p{margin:0 0 1rem;color:var(--suave)}
.acao{display:inline-flex;align-items:center;justify-content:center;min-height:48px;min-width:12rem;padding:0 1.5rem;margin-top:.5rem;background:var(--botao);color:var(--botao-texto);border-radius:.75rem;font-weight:700;text-decoration:none}
.acao:focus-visible{outline:3px solid var(--foco);outline-offset:4px}
#st{min-height:1.6em;margin:1rem 0 0;font-size:.95rem}
</style></head><body><main>
<img src="/brand/icon-192.png" width="72" height="72" alt="">
<h1>Sem conexão com a internet</h1>
<p>Não conseguimos abrir esta página agora. Confira o Wi-Fi ou os dados móveis e tente de novo.</p>
<p>Por segurança, não mostramos uma cópia antiga: seus horários e dados só aparecem com conexão.</p>
<p>Quando a conexão voltar, toque em Tentar novamente.</p>
<a class="acao" id="r" href="">Tentar novamente</a>
<p id="st" role="status"></p>
</main><script>${OFFLINE_SCRIPT}</script></body></html>`;

let offlineScriptHash = null;
function offlineScriptCsp() {
  // sem o hash o CSP bloqueia o script e a página continua legível: o link recarrega do mesmo jeito
  offlineScriptHash ??= Promise.resolve()
    .then(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(OFFLINE_SCRIPT)))
    .then((digest) => `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`)
    .catch(() => "'none'");
  return offlineScriptHash;
}

async function connectionUnavailable() {
  const script = await offlineScriptCsp();
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src ${script}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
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
        return await connectionUnavailable();
      } finally {
        clearTimeout(timeout);
      }
    })(),
  );
});
