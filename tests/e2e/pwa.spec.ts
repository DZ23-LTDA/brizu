import { test, expect } from "@playwright/test";
import { assertMutableE2ETarget } from "./support/safety";

/**
 * PWA e service worker.
 *
 * Estes testes nasceram de um defeito real: a imagem de produção subia
 * "healthy" e servia TODAS as rotas SSR, mas devolvia 404 para tudo em
 * `.output/public` — favicon, manifests e `sw.js`. Sem service worker não há
 * Web Push nem instalação como app, e nada disso quebra nenhuma rota, então
 * passava despercebido.
 */

test("service worker e handler de push são servidos", async ({ request }) => {
  for (const caminho of ["/sw.js", "/push-handler.js"]) {
    const res = await request.get(caminho);
    expect(res.status(), `${caminho} precisa existir para o Web Push funcionar`).toBe(200);
  }
});

test("manifests e ícones do PWA são servidos", async ({ request }) => {
  for (const caminho of [
    "/manifest-site.json",
    "/manifest-app.json",
    "/manifest-admin.json",
    "/favicon.ico",
  ]) {
    const res = await request.get(caminho);
    expect(res.status(), `${caminho} ausente quebra a instalação como app`).toBe(200);
  }
});

test("manifest aponta para ícones que existem", async ({ request }) => {
  const res = await request.get("/manifest-app.json");
  expect(res.status()).toBe(200);
  const manifest = (await res.json()) as { icons?: Array<{ src: string }> };
  const icones = manifest.icons ?? [];
  expect(icones.length).toBeGreaterThan(0);

  for (const icone of icones) {
    const r = await request.get(icone.src);
    expect(r.status(), `ícone declarado no manifest e ausente: ${icone.src}`).toBe(200);
  }
});

test("robots.txt existe", async ({ request }) => {
  const res = await request.get("/robots.txt");
  expect(res.status()).toBe(200);
});

/**
 * Webhooks: fail-closed com a aplicação de pé.
 *
 * Estes testes rodam contra o servidor real, não contra mocks. O que eles
 * garantem é que nenhum webhook aceita chamada não autenticada — e que nenhum
 * responde 200 para uma chamada que não vai processar, porque o provedor
 * externo interpreta 200 como entregue e para de tentar.
 */
test("nenhum webhook aceita chamada sem autenticação", async ({ request }) => {
  assertMutableE2ETarget("unauthenticated webhook rejection probes");
  // 429 (rate-limited) é recusa válida em QUALQUER destes: o alvo do teste é
  // "não ACEITA/processa chamada sem auth", e ser barrado pelo rate limiter também
  // é não aceitar. Sem isto, rodar a suíte repetidamente (que aquece o balde do
  // limiter) faz um webhook responder 429 e o teste falha por um artefato de estado,
  // não por regressão de segurança. Um 2xx (aceitação real) continua reprovando.
  const casos: Array<[string, number[]]> = [
    ["/api/public/hooks/woovi-webhook", [401, 429, 503]],
    ["/api/public/meta-webhook", [401, 403, 429, 503]],
    ["/api/cron/outbox-process", [401, 429]],
    ["/api/public/hooks/billing-reconcile", [401, 429]],
    ["/webhook/stripe", [400, 401, 429]],
    ["/webhook/stripe?env=live", [400, 401, 429]],
  ];

  for (const [caminho, aceitos] of casos) {
    const res = await request.post(caminho, { data: {}, failOnStatusCode: false });
    expect(
      aceitos,
      `${caminho} devolveu ${res.status()} — webhook precisa recusar chamada não autenticada`,
    ).toContain(res.status());
  }
});

test("challenge da Meta com token errado não é aceito", async ({ request }) => {
  const res = await request.get(
    "/api/public/meta-webhook?hub.mode=subscribe&hub.challenge=123&hub.verify_token=errado",
    { failOnStatusCode: false },
  );
  expect([401, 403, 503]).toContain(res.status());
  expect(await res.text()).not.toContain("123");
});
