/**
 * Security retest — regressões nomeadas (DZ23 REALTIME PR #2 §8).
 *
 * META_INVALID_SIGNATURE_REJECTED
 * META_MISSING_SIGNATURE_REJECTED
 * META_REPLAY_REJECTED
 * META_DUPLICATE_EVENT_IDEMPOTENT
 * META_CROSS_TENANT_FORGED_PAYLOAD_REJECTED
 * GOOGLE_UNKNOWN_CHANNEL_REJECTED
 * GOOGLE_INVALID_TOKEN_REJECTED
 * GOOGLE_REPLAY_IDEMPOTENT
 * GOOGLE_BUSY_PRIVACY_PASS
 *
 * Todas devem passar porque o código de produção foi endurecido —
 * nenhuma expectativa foi reduzida.
 */
import { createHmac } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockProcessWhatsAppInbound = vi.fn().mockResolvedValue({ ok: true });
const mockReconcileCalendarEvents = vi.fn().mockResolvedValue({ ok: true });

/** Resultados por tabela + captura de chamadas para o client fake. */
const dbResults: Record<string, { data: unknown; error: unknown }> = {};
const dbCalls: Record<string, Array<{ method: string; args: unknown[] }>> = {};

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
        return (...args: unknown[]) => {
          (dbCalls[table] ??= []).push({ method: prop, args });
          return proxy;
        };
      },
    },
  );
  return proxy;
}

const supabaseFrom = vi.fn((table: string) => queryProxy(table));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (...args: unknown[]) => supabaseFrom(...(args as [string])) },
}));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: vi.fn().mockReturnValue("127.0.0.1"),
  tooManyRequests: vi.fn().mockReturnValue(new Response("Too Many Requests", { status: 429 })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/whatsapp-inbound.server", () => ({
  processWhatsAppInbound: (...args: unknown[]) => mockProcessWhatsAppInbound(...args),
}));
vi.mock("@/lib/google-calendar.server", () => ({
  reconcileCalendarEvents: (...args: unknown[]) => mockReconcileCalendarEvents(...args),
}));
vi.mock("@/lib/realtime/observability.server", () => ({
  logEvent: vi.fn(),
  metricCounter: vi.fn(),
  METRICS: { GOOGLE_SYNC_FAILURES: "google_sync_failures" },
}));
vi.mock("@/lib/realtime/event-emitter.server", () => ({
  emitEvent: vi.fn().mockResolvedValue({ ok: true }),
}));

import { Route as MetaRoute } from "../../src/routes/api/public/meta-webhook";
import { Route as GcalRoute } from "../../src/routes/api/public/hooks/google-calendar-webhook";
import { importBusyBlocksHardened } from "@/lib/realtime/google-calendar-hardening.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const metaPost = (MetaRoute.options.server as any).handlers.POST as (i: any) => Promise<Response>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gcalPost = (GcalRoute.options.server as any).handlers.POST as (i: any) => Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(dbResults)) delete dbResults[k];
  for (const k of Object.keys(dbCalls)) delete dbCalls[k];
  delete process.env.META_VERIFY_TOKEN;
  delete process.env.DZ23_META_APP_SECRET;
  delete process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET;
});

function metaPayload(overrides?: {
  timestamp?: number;
  messageId?: string;
  displayPhoneNumber?: string;
  forgedTopLevel?: Record<string, unknown>;
}) {
  return {
    object: "whatsapp_business_account",
    ...(overrides?.forgedTopLevel ?? {}),
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              metadata: {
                phone_number_id: "PN-1",
                display_phone_number: overrides?.displayPhoneNumber ?? "551188887777",
              },
              messages: [
                {
                  id: overrides?.messageId ?? "wamid.RETEST1",
                  from: "5511999990000",
                  type: "text",
                  timestamp: String(overrides?.timestamp ?? Math.floor(Date.now() / 1000)),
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

function signedRequest(rawBody: string, secret: string | null): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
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

// ------------------------------------------------------------------
// META
// ------------------------------------------------------------------
describe("Security retest — Meta webhook", () => {
  it("META_MISSING_SIGNATURE_REJECTED", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    const res = await metaPost({ request: signedRequest(JSON.stringify(metaPayload()), null) });
    expect(res.status).toBe(401);
    expect(mockProcessWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("META_INVALID_SIGNATURE_REJECTED", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    const raw = JSON.stringify(metaPayload());
    const res = await metaPost({ request: signedRequest(raw, "secret-do-atacante") });
    expect(res.status).toBe(401);
    expect(mockProcessWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("META_REPLAY_REJECTED", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    dbResults["integration_providers"] = { data: [], error: null };
    const stale = metaPayload({ timestamp: Math.floor(Date.now() / 1000) - 11 * 60 });
    const res = await metaPost({ request: signedRequest(JSON.stringify(stale), "inst-secret") });
    expect(res.status).toBe(200); // ack para a Meta não reenviar em loop
    expect(mockProcessWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("META_DUPLICATE_EVENT_IDEMPOTENT", async () => {
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    dbResults["integration_providers"] = { data: [], error: null };
    dbResults["idempotency_keys"] = {
      data: { key: "meta-webhook:msg:wamid.RETEST1" },
      error: null,
    };
    const res = await metaPost({
      request: signedRequest(JSON.stringify(metaPayload()), "inst-secret"),
    });
    expect(res.status).toBe(200);
    expect(mockProcessWhatsAppInbound).not.toHaveBeenCalled();
    // Nenhum novo registro de idempotência é gravado para duplicata.
    const inserts = (dbCalls["idempotency_keys"] ?? []).filter((c) => c.method === "insert");
    expect(inserts).toHaveLength(0);
  });

  it("META_CROSS_TENANT_FORGED_PAYLOAD_REJECTED (sem candidato a secret → 401)", async () => {
    // Atacante assina com o secret do tenant A, forjando entrega ao tenant B.
    // Tenant B resolvido por phone_number_id não tem secret derivável e não
    // há secret institucional → nada pode ser verificado → fail-closed.
    delete process.env.DZ23_META_APP_SECRET;
    dbResults["integration_providers"] = {
      data: [
        {
          shop_id: "shop-do-tenant-b",
          config: { phone_number_id: "PN-1", display_phone_number: "551188887777" },
          credentials_enc: {},
          enabled: true,
        },
      ],
      error: null,
    };
    const raw = JSON.stringify(
      metaPayload({ forgedTopLevel: { tenant_id: "tenant-forjado", shop_id: "shop-forjado" } }),
    );
    const res = await metaPost({ request: signedRequest(raw, "secret-do-tenant-a") });
    expect(res.status).toBe(401);
    expect(mockProcessWhatsAppInbound).not.toHaveBeenCalled();
  });

  it("META_CROSS_TENANT_FORGED_PAYLOAD_REJECTED (autoridade vem do banco, não do payload)", async () => {
    // Mesmo com assinatura válida, display_phone_number/shop_id/tenant_id do
    // payload NÃO são autoridade: o 'to' processado vem do tenant resolvido
    // em integration_providers pelo phone_number_id.
    process.env.DZ23_META_APP_SECRET = "inst-secret";
    dbResults["integration_providers"] = {
      data: [
        {
          shop_id: "shop-real",
          config: { phone_number_id: "PN-1", display_phone_number: "5511REAL" },
          credentials_enc: {},
          enabled: true,
        },
      ],
      error: null,
    };
    dbResults["idempotency_keys"] = { data: null, error: null };
    const raw = JSON.stringify(
      metaPayload({
        displayPhoneNumber: "5511FAKE",
        forgedTopLevel: { tenant_id: "tenant-forjado", shop_id: "shop-forjado" },
      }),
    );
    const res = await metaPost({ request: signedRequest(raw, "inst-secret") });
    expect(res.status).toBe(200);
    expect(mockProcessWhatsAppInbound).toHaveBeenCalledTimes(1);
    expect(mockProcessWhatsAppInbound).toHaveBeenCalledWith(
      expect.objectContaining({ to: "5511REAL" }),
    );
  });
});

// ------------------------------------------------------------------
// GOOGLE CALENDAR
// ------------------------------------------------------------------
describe("Security retest — Google Calendar webhook", () => {
  it("GOOGLE_INVALID_TOKEN_REJECTED", async () => {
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
    expect(mockReconcileCalendarEvents).not.toHaveBeenCalled();
  });

  it("GOOGLE_UNKNOWN_CHANNEL_REJECTED", async () => {
    process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET = "gcal-secret";
    dbResults["professional_calendar_tokens"] = { data: null, error: null };
    const req = new Request("http://x", {
      method: "POST",
      headers: {
        "x-goog-channel-id": "ch-desconhecido",
        "x-goog-resource-id": "r-desconhecido",
        "x-goog-resource-state": "exists",
        "x-goog-channel-token": createHmac("sha256", "gcal-secret")
          .update("ch-desconhecido")
          .digest("hex"),
      },
    });
    const res = await gcalPost({ request: req });
    expect(res.status).toBe(404);
    expect(mockReconcileCalendarEvents).not.toHaveBeenCalled();
  });

  it("GOOGLE_REPLAY_IDEMPOTENT", async () => {
    process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET = "gcal-secret";
    dbResults["professional_calendar_tokens"] = {
      data: { professional_id: "prof-1" },
      error: null,
    };
    dbResults["idempotency_keys"] = { data: { key: "gcal-webhook:ch1:m-123" }, error: null };
    const req = new Request("http://x", {
      method: "POST",
      headers: {
        "x-goog-channel-id": "ch1",
        "x-goog-resource-id": "r1",
        "x-goog-resource-state": "exists",
        "x-goog-channel-token": createHmac("sha256", "gcal-secret").update("ch1").digest("hex"),
        "x-goog-message-id": "m-123",
      },
    });
    const res = await gcalPost({ request: req });
    expect(res.status).toBe(200);
    expect(mockReconcileCalendarEvents).not.toHaveBeenCalled();
  });

  it("GOOGLE_RELEITURA_ADIADA_NAO_DEDUPLICA", async () => {
    // Outra releitura da mesma agenda em andamento: o pedido fica no banco,
    // o aviso é aceito (202) mas não é marcado como processado.
    process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET = "gcal-secret";
    dbResults["professional_calendar_tokens"] = {
      data: { professional_id: "prof-1" },
      error: null,
    };
    dbResults["idempotency_keys"] = { data: null, error: null };
    mockReconcileCalendarEvents.mockResolvedValueOnce({ ok: false, count: 0, adiada: true });
    const req = new Request("http://x", {
      method: "POST",
      headers: {
        "x-goog-channel-id": "ch1",
        "x-goog-resource-id": "r1",
        "x-goog-resource-state": "exists",
        "x-goog-channel-token": createHmac("sha256", "gcal-secret").update("ch1").digest("hex"),
        "x-goog-message-id": "m-adiada",
      },
    });
    const res = await gcalPost({ request: req });
    expect(res.status).toBe(202);
    const inserts = (dbCalls["idempotency_keys"] ?? []).filter((c) => c.method === "insert");
    expect(inserts).toHaveLength(0);
  });

  it("GOOGLE_RELEITURA_PENDENTE_NAO_DEDUPLICA", async () => {
    process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET = "gcal-secret";
    dbResults["professional_calendar_tokens"] = {
      data: { professional_id: "prof-1" },
      error: null,
    };
    dbResults["idempotency_keys"] = { data: null, error: null };
    mockReconcileCalendarEvents.mockResolvedValueOnce({ ok: true, count: 3, pendente: true });
    const req = new Request("http://x", {
      method: "POST",
      headers: {
        "x-goog-channel-id": "ch1",
        "x-goog-resource-id": "r1",
        "x-goog-resource-state": "exists",
        "x-goog-channel-token": createHmac("sha256", "gcal-secret").update("ch1").digest("hex"),
        "x-goog-message-id": "m-pendente",
      },
    });
    const res = await gcalPost({ request: req });
    expect(res.status).toBe(202);
    const inserts = (dbCalls["idempotency_keys"] ?? []).filter((c) => c.method === "insert");
    expect(inserts).toHaveLength(0);
  });

  it("GOOGLE_BUSY_PRIVACY_PASS", async () => {
    // Busy blocks importados NUNCA carregam o summary real do evento Google:
    // apenas rótulos de privacidade ("Indisponível" / "Agenda pessoal").
    const imported = await importBusyBlocksHardened("prof-1", [
      { start: "2026-08-19T10:00:00Z", end: "2026-08-19T11:00:00Z", source: "google_calendar" },
      { start: "2026-08-19T12:00:00Z", end: "2026-08-19T13:00:00Z", source: "personal" },
    ]);
    expect(imported).toBe(2);

    const upserts = (dbCalls["calendar_busy_blocks"] ?? []).filter((c) => c.method === "upsert");
    expect(upserts).toHaveLength(2);
    for (const call of upserts) {
      const row = call.args[0] as Record<string, unknown>;
      expect(["Indisponível", "Agenda pessoal"]).toContain(row.label);
      expect(row).not.toHaveProperty("summary");
      expect(row).not.toHaveProperty("title");
      expect(row).not.toHaveProperty("description");
      expect(row.source).toBe("google_sync");
    }
  });
});
