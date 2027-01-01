/**
 * Quest §29 — Security tests: webhooks públicos (spoof/replay/dedup/auth).
 * Cobre: Meta Cloud API (§13), Woovi (§16), blog cron (§25) e Google
 * Calendar (§6). Nenhum caminho pode mutar estado sem autenticação válida.
 */
import { createHmac } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";

// ---------- mocks compartilhados ----------
const processWhatsAppInbound = vi.fn().mockResolvedValue({ ok: true });
const applyWooviWebhook = vi.fn().mockResolvedValue({ applied: true, reason: null });
const publishScheduledPosts = vi.fn().mockResolvedValue(0);
const runBlogGeneration = vi.fn().mockResolvedValue({ status: "SUCCESS", run_id: "run-1" });

/** Resultado por tabela para o client fake do Supabase. */
const dbResults: Record<string, { data: unknown; error: unknown }> = {};

function queryProxy(table: string) {
  const result = () => dbResults[table] ?? { data: null, error: null };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const proxy: any = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "then") {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return (res: any, rej: any) => Promise.resolve(result()).then(res, rej);
        }
        return () => proxy;
      },
    },
  );
  return proxy;
}

const supabaseFrom = vi.fn((table: string) => queryProxy(table));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (...args: unknown[]) => supabaseFrom(...(args as [string])) },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: vi.fn().mockReturnValue("127.0.0.1"),
  tooManyRequests: vi.fn().mockReturnValue(new Response("Too Many Requests", { status: 429 })),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/atendimento/whatsapp-inbound.server", () => ({
  processWhatsAppInbound: (...args: unknown[]) => processWhatsAppInbound(...args),
}));
vi.mock("@/lib/financeiro/billing.server", () => ({
  applyWooviWebhook: (...args: unknown[]) => applyWooviWebhook(...args),
}));
vi.mock("@/lib/conteudo/blog.server", () => ({
  publishScheduledPosts: () => publishScheduledPosts(),
  runBlogGeneration: (...args: unknown[]) => runBlogGeneration(...args),
}));
vi.mock("@/lib/google/google-calendar.server", () => ({
  reconcileCalendarEvents: vi.fn().mockResolvedValue({ ok: true }),
}));

import {
  META_WEBHOOK_MAX_BYTES,
  Route as MetaRoute,
} from "../../src/routes/api/public/meta-webhook";
import { Route as WooviRoute } from "../../src/routes/api/public/hooks/woovi-webhook";
import { Route as BlogCronRoute } from "../../src/routes/api/public/hooks/blog-cron";
import { Route as GcalRoute } from "../../src/routes/api/public/hooks/google-calendar-webhook";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const metaPost = (MetaRoute.options.server as any).handlers.POST as (i: any) => Promise<Response>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const metaGet = (MetaRoute.options.server as any).handlers.GET as (i: any) => Promise<Response>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wooviPost = (WooviRoute.options.server as any).handlers.POST as (i: any) => Promise<Response>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const blogCronPost = (BlogCronRoute.options.server as any).handlers.POST as (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  i: any,
) => Promise<Response>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gcalPost = (GcalRoute.options.server as any).handlers.POST as (i: any) => Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(dbResults)) delete dbResults[k];
  delete process.env.META_VERIFY_TOKEN;
  delete process.env.DZ23_META_APP_SECRET;
  delete process.env.WOOVI_WEBHOOK_AUTHORIZATION;
  delete process.env.CRON_SECRET;
  delete process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET;
  delete process.env.BLOG_GENERATION_ENABLED;
});

// ------------------------------------------------------------------
// §13 — Meta WhatsApp Cloud API
// ------------------------------------------------------------------
function metaPayload(timestamp?: number) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "PN-1", display_phone_number: "551188887777" },
              messages: [
                {
                  id: "wamid.TESTE1",
                  from: "5511999990000",
                  type: "text",
                  timestamp: String(timestamp ?? Math.floor(Date.now() / 1000)),
                  text: { body: "olá" },
                },
              ],
              contacts: [{ profile: { name: "Cliente" } }],
            },
          },
        ],
      },
    ],
  };
}

function signedRequest(rawBody: string, secret: string | null, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (secret) {
    headers["x-hub-signature-256"] =
      `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  }
  return new Request("http://localhost/api/public/meta-webhook", {
    method: "POST",
    headers,
    body: rawBody,
  });
}

describe("§13 Meta webhook — challenge (GET)", () => {
  it("sem META_VERIFY_TOKEN → 503 (fail-closed)", async () => {
    const res = await metaGet({
      request: new Request("http://x/?hub.mode=subscribe&hub.verify_token=t&hub.challenge=c"),
    });
    expect(res.status).toBe(503);
  });
  it("token errado → 403", async () => {
    process.env.META_VERIFY_TOKEN = "certo";
    const res = await metaGet({
      request: new Request("http://x/?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=c"),
    });
    expect(res.status).toBe(403);
  });
  it("token correto → ecoa o challenge", async () => {
    process.env.META_VERIFY_TOKEN = "certo";
    const res = await metaGet({
      request: new Request(
        "http://x/?hub.mode=subscribe&hub.verify_token=certo&hub.challenge=4242",
      ),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("4242");
  });
});

describe("§13 Meta webhook — assinatura / anti-spoof (POST)", () => {
  it("applies one IP limit per request and keeps the previous effective quota", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    const res = await metaPost({
      request: signedRequest(JSON.stringify(metaPayload()), "inst-secret"),
    });
    expect(res.status).toBe(200);
    expect(checkRateLimit).toHaveBeenCalledOnce();
    expect(checkRateLimit).toHaveBeenCalledWith("meta-webhook:127.0.0.1", 30, 60);
  });

  it("rejects an oversized body before database access or signature parsing", async () => {
    const request = new Request("http://localhost/api/public/meta-webhook", {
      method: "POST",
      body: " ".repeat(META_WEBHOOK_MAX_BYTES + 1),
    });
    const res = await metaPost({ request });
    expect(res.status).toBe(413);
    expect(supabaseFrom).not.toHaveBeenCalled();
    expect(processWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("sem assinatura → 401 + audit", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    const res = await metaPost({ request: signedRequest(JSON.stringify(metaPayload()), null) });
    expect(res.status).toBe(401);
    expect(processWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("assinatura forjada (secret errado) → 401", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    const raw = JSON.stringify(metaPayload());
    const res = await metaPost({ request: signedRequest(raw, "secret-do-atacante") });
    expect(res.status).toBe(401);
    expect(processWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("sem secret configurado E sem tenant → 401 (signature_unverifiable)", async () => {
    dbResults["integration_providers"] = { data: [], error: null };
    const res = await metaPost({
      request: signedRequest(JSON.stringify(metaPayload()), "qualquer"),
    });
    expect(res.status).toBe(401);
  });

  it("payload não-whatsapp → 400", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    const res = await metaPost({
      request: signedRequest(JSON.stringify({ object: "page" }), "inst-secret"),
    });
    expect(res.status).toBe(400);
  });

  it("assinatura institucional válida + tenant desconhecido → 200 sem processar (loja nunca sai do telefone)", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    dbResults["integration_providers"] = { data: [], error: null };
    dbResults["idempotency_keys"] = { data: null, error: null };
    const res = await metaPost({
      request: signedRequest(JSON.stringify(metaPayload()), "inst-secret"),
    });
    expect(res.status).toBe(200);
    expect(processWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("anti-replay: mensagem >10min é descartada mesmo com assinatura válida", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    dbResults["integration_providers"] = { data: [], error: null };
    const stale = metaPayload(Math.floor(Date.now() / 1000) - 11 * 60);
    const res = await metaPost({ request: signedRequest(JSON.stringify(stale), "inst-secret") });
    expect(res.status).toBe(200);
    expect(processWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("dedup: message id já visto não é reprocessado", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    dbResults["integration_providers"] = { data: [], error: null };
    dbResults["idempotency_keys"] = { data: { key: "meta-webhook:msg:wamid.TESTE1" }, error: null };
    const res = await metaPost({
      request: signedRequest(JSON.stringify(metaPayload()), "inst-secret"),
    });
    expect(res.status).toBe(200);
    expect(processWhatsAppInbound).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------
// §16 — Woovi PIX
// ------------------------------------------------------------------
describe("§16 Woovi webhook", () => {
  it("sem WOOVI_WEBHOOK_AUTHORIZATION → 503 (fail-closed)", async () => {
    const res = await wooviPost({
      request: new Request("http://x", { method: "POST", body: "{}" }),
    });
    expect(res.status).toBe(503);
  });
  it("bearer errado → 401", async () => {
    process.env.WOOVI_WEBHOOK_AUTHORIZATION = "woovi-secret";
    const req = new Request("http://x", {
      method: "POST",
      headers: { authorization: "Bearer errado" },
      body: JSON.stringify({ charge: { correlationID: "c1", status: "COMPLETED" } }),
    });
    const res = await wooviPost({ request: req });
    expect(res.status).toBe(401);
    expect(applyWooviWebhook).not.toHaveBeenCalled();
  });
  it("bearer correto mas sem identificador da charge → 400", async () => {
    process.env.WOOVI_WEBHOOK_AUTHORIZATION = "woovi-secret";
    const req = new Request("http://x", {
      method: "POST",
      headers: { authorization: "Bearer woovi-secret" },
      body: JSON.stringify({ charge: { status: "COMPLETED" } }),
    });
    const res = await wooviPost({ request: req });
    expect(res.status).toBe(400);
  });
  it("evento válido → aplica transição uma única vez", async () => {
    process.env.WOOVI_WEBHOOK_AUTHORIZATION = "woovi-secret";
    dbResults["idempotency_keys"] = { data: null, error: null };
    dbResults["pix_charges"] = { data: [{ id: "pix-1" }], error: null };
    const req = new Request("http://x", {
      method: "POST",
      headers: { authorization: "Bearer woovi-secret" },
      body: JSON.stringify({
        charge: { correlationID: "dz23-shop-plan-key", status: "COMPLETED" },
      }),
    });
    const res = await wooviPost({ request: req });
    expect(res.status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
  });
  // Repetição, entregas simultâneas e claim parado: tests/integration/
  // woovi-webhook-dedup.test.ts (precisa de uma tabela que respeite a chave
  // primária; o cliente falso daqui devolve o mesmo resultado a toda operação).
});

// ------------------------------------------------------------------
// §25 — Blog cron (scheduler no Core)
// ------------------------------------------------------------------
// A rotina brizu-blog (migração 20261124002850) manda o CRON_SECRET no
// cabeçalho x-cron-secret, como as outras rotinas; o Bearer do segredo próprio
// antigo (BLOG_CRON_SECRET) não existe mais.
describe("§25 Blog cron endpoint", () => {
  const pedido = (headers: Record<string, string> = {}) =>
    new Request("http://x", { method: "POST", headers, body: "{}" });
  it("sem CRON_SECRET no app → 503 (fail-closed)", async () => {
    const res = await blogCronPost({ request: pedido({ "x-cron-secret": "cron-secret" }) });
    expect(res.status).toBe(503);
    expect(publishScheduledPosts).not.toHaveBeenCalled();
  });
  it("segredo errado ou ausente → 401", async () => {
    process.env.CRON_SECRET = "cron-secret";
    expect((await blogCronPost({ request: pedido({ "x-cron-secret": "hacker" }) })).status).toBe(
      401,
    );
    expect((await blogCronPost({ request: pedido() })).status).toBe(401);
    expect(publishScheduledPosts).not.toHaveBeenCalled();
  });
  it("o Bearer antigo é recusado, mesmo com o valor certo", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const res = await blogCronPost({ request: pedido({ authorization: "Bearer cron-secret" }) });
    expect(res.status).toBe(401);
    expect(publishScheduledPosts).not.toHaveBeenCalled();
  });
  it("segredo correto publica agendados; geração só com flag", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const res = await blogCronPost({ request: pedido({ "x-cron-secret": "cron-secret" }) });
    expect(res.status).toBe(200);
    expect(publishScheduledPosts).toHaveBeenCalledTimes(1);
    expect(runBlogGeneration).not.toHaveBeenCalled(); // flag desligada
  });
  it("flag BLOG_GENERATION_ENABLED=true dispara geração das duas brands", async () => {
    process.env.CRON_SECRET = "cron-secret";
    process.env.BLOG_GENERATION_ENABLED = "true";
    const res = await blogCronPost({ request: pedido({ "x-cron-secret": "cron-secret" }) });
    expect(res.status).toBe(200);
    expect(runBlogGeneration).toHaveBeenCalledTimes(2);
  });
});

// ------------------------------------------------------------------
// §6 — Google Calendar push
// ------------------------------------------------------------------
/**
 * Token de canal do Google Calendar.
 *
 * A convergencia PR#1 x PR#2 trocou o segredo compartilhado por um token POR
 * CANAL: HMAC-SHA256(channelId) com o segredo de servidor. O emissor
 * (`watchCalendar`) manda esse valor no registro do canal e o receptor o
 * recalcula. Estes testes passam a derivar o token do mesmo jeito — a
 * expectativa NAO foi reduzida: token forjado continua 401, canal desconhecido
 * continua 404, replay continua idempotente.
 */
function gcalChannelToken(channelId: string, secret = "gcal-secret"): string {
  return createHmac("sha256", secret).update(channelId).digest("hex");
}

describe("§6 Google Calendar webhook", () => {
  it("headers obrigatórios ausentes → 400", async () => {
    const res = await gcalPost({ request: new Request("http://x", { method: "POST" }) });
    expect(res.status).toBe(400);
  });
  it("token de canal forjado → 401", async () => {
    process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET = "gcal-secret";
    const req = new Request("http://x", {
      method: "POST",
      headers: {
        "x-goog-channel-id": "ch1",
        "x-goog-resource-id": "r1",
        "x-goog-resource-state": "exists",
        "x-goog-channel-token": "forjado",
      },
    });
    const res = await gcalPost({ request: req });
    expect(res.status).toBe(401);
  });
  it("token correto + estado sync → 200 ok", async () => {
    process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET = "gcal-secret";
    const req = new Request("http://x", {
      method: "POST",
      headers: {
        "x-goog-channel-id": "ch1",
        "x-goog-resource-id": "r1",
        "x-goog-resource-state": "sync",
        "x-goog-channel-token": gcalChannelToken("ch1"),
      },
    });
    const res = await gcalPost({ request: req });
    expect(res.status).toBe(200);
  });
  it("canal desconhecido → 404 (sem reconcile)", async () => {
    process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET = "gcal-secret";
    dbResults["professional_calendar_tokens"] = { data: null, error: null };
    const req = new Request("http://x", {
      method: "POST",
      headers: {
        "x-goog-channel-id": "ch-unknown",
        "x-goog-resource-id": "r-unknown",
        "x-goog-resource-state": "exists",
        "x-goog-channel-token": gcalChannelToken("ch-unknown"),
      },
    });
    const res = await gcalPost({ request: req });
    expect(res.status).toBe(404);
  });
});
