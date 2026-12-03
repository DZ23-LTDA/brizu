/**
 * Evolution webhook — persiste mensagem + intenção Sofia atomicamente.
 *
 * O webhook do Evolution deve confirmar entrega em <5s ou o servidor faz retry
 * e duplica mensagens. O webhook só confirma depois de a mensagem e o outbox
 * terem sido persistidos pela mesma RPC, enquanto o worker despacha depois.
 * Este teste mocka o supabaseAdmin para garantir que:
 *  - O handler retorna 200 sem executar a Sofia no request.
 *  - O HMAC é validado via header `apikey`.
 *  - Instância desconhecida retorna o mesmo 401 genérico das demais falhas de autenticação.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mocks compartilhados (preenchidos por teste)
let mockShop: { id: string } | null = { id: "shop-1" };
const mockSecret = "test-evolution-secret";
const rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
const updateCalls: Array<{ table: string; patch: Record<string, unknown> }> = [];
const eqCalls: Array<{ table: string; column: string; value: unknown }> = [];
// toda escrita (insert/upsert), para provar que um evento NÃO gravou nada
const writeCalls: Array<{ table: string; op: string; row: unknown }> = [];
let persistRpcError: string | null = null;
let persistRpcResult = [
  {
    message_id: "msg-1",
    message_inserted: true,
    outbox_id: "outbox-1",
    outbox_enqueued: true,
  },
];

vi.mock("@/integrations/supabase/client.server", () => {
  const makeBuilder = (table: string) => {
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (row: unknown) => {
        writeCalls.push({ table, op: "insert", row });
        return b;
      },
      update: (patch: Record<string, unknown>) => {
        updateCalls.push({ table, patch });
        return b;
      },
      upsert: (row: unknown) => {
        writeCalls.push({ table, op: "upsert", row });
        return b;
      },
      delete: () => {
        writeCalls.push({ table, op: "delete", row: null });
        return b;
      },
      eq: (column: string, value: unknown) => {
        eqCalls.push({ table, column, value });
        return b;
      },
      gte: () => b,
      lte: () => b,
      in: () => b,
      not: () => b,
      order: () => b,
      limit: () => b,
      single: async () => {
        if (table === "shops") return { data: mockShop, error: null };
        if (table === "shop_secrets")
          return { data: { evolution_webhook_secret: mockSecret }, error: null };
        if (table === "whatsapp_conversations") return { data: { id: "conv-1" }, error: null };
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        if (table === "shops") return { data: mockShop, error: null };
        if (table === "shop_secrets")
          return { data: { evolution_webhook_secret: mockSecret }, error: null };
        if (table === "whatsapp_conversations") return { data: { id: "conv-1" }, error: null };
        if (table === "whatsapp_messages") return { data: { id: "msg-1" }, error: null };
        return { data: null, error: null };
      },
      then: (fn: (v: { data: null; error: null }) => unknown) =>
        Promise.resolve({ data: null, error: null }).then(fn),
    };
    return b;
  };
  return {
    supabaseAdmin: {
      from: (t: string) => makeBuilder(t),
      rpc: async (name: string, params: Record<string, unknown>) => {
        rpcCalls.push({ name, params });
        if (name === "persist_whatsapp_message_with_sofia_outbox") {
          return {
            data: persistRpcError
              ? null
              : persistRpcResult.map((row) =>
                  params.p_sofia_idempotency_key
                    ? row
                    : { ...row, outbox_id: null, outbox_enqueued: false },
                ),
            error: persistRpcError ? { message: persistRpcError } : null,
          };
        }
        return { data: null, error: null };
      },
    },
  };
});

vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "127.0.0.1",
  tooManyRequests: () => new Response("rate", { status: 429 }),
}));

// Simula Sofia que só termina quando o teste libera (sem espera fixa): se o
// webhook a aguardasse, a resposta ficaria presa no portão e o teste falharia.
let sofiaCallCount = 0;
let liberarSofia: () => void = () => {};
let portaoSofia = new Promise<void>((r) => (liberarSofia = r));
vi.mock("@/lib/sofia-barber.server", () => ({
  sofiaBarberReply: vi.fn(async () => {
    sofiaCallCount++;
    await portaoSofia;
    return { ok: true, text: "olá" };
  }),
}));

vi.mock("@/lib/observability.server", () => ({
  reportError: async () => {},
}));

describe("evolution-webhook (durable Sofia outbox)", () => {
  beforeEach(() => {
    sofiaCallCount = 0;
    portaoSofia = new Promise<void>((r) => (liberarSofia = r));
    mockShop = { id: "shop-1" };
    rpcCalls.length = 0;
    updateCalls.length = 0;
    eqCalls.length = 0;
    writeCalls.length = 0;
    persistRpcError = null;
    persistRpcResult = [
      {
        message_id: "msg-1",
        message_inserted: true,
        outbox_id: "outbox-1",
        outbox_enqueued: true,
      },
    ];
  });
  afterEach(() => {
    liberarSofia();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("responde 200 em <1s depois de assegurar a mensagem e o outbox sem chamar Sofia", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const body = JSON.stringify({
      event: "messages.upsert",
      instance: "inst-A",
      apikey: mockSecret,
      data: {
        messages: [
          {
            key: { id: "ext-1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
            pushName: "Cliente Teste",
            message: { conversation: "oi" },
          },
        ],
      },
    });

    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body,
    });

    const t0 = Date.now();
    const res = await handler({ request, params: { instanceId: "inst-A" } });
    const elapsed = Date.now() - t0;

    expect(res.status).toBe(200);
    expect(elapsed).toBeLessThan(1000);
    expect(sofiaCallCount).toBe(0);
    expect(rpcCalls).toContainEqual({
      name: "persist_whatsapp_message_with_sofia_outbox",
      params: expect.objectContaining({
        p_shop_id: "shop-1",
        p_conversation_id: "conv-1",
        p_external_id: "ext-1",
        p_sofia_idempotency_key: "evolution:inst-A:ext-1",
      }),
    });
  }, 10_000);

  it("rejeita request sem assinatura/apikey válida com 401", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: "wrong-secret" },
      body: JSON.stringify({ event: "messages.upsert", data: {} }),
    });

    const res = await handler({ request, params: { instanceId: "inst-A" } });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
  });

  it.each(["open", "close", "connecting"])(
    "connection.update (%s) é só observado: não grava status na loja (sem generation, poderia regredir)",
    async (estadoConexao) => {
      const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
      const handler = (
        mod.Route.options as unknown as {
          server: {
            handlers: {
              POST: (ctx: {
                request: Request;
                params: { instanceId: string };
              }) => Promise<Response>;
            };
          };
        }
      ).server.handlers.POST;
      const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
        method: "POST",
        headers: { "content-type": "application/json", apikey: mockSecret },
        body: JSON.stringify({
          event: "connection.update",
          instance: "inst-A",
          apikey: mockSecret,
          data: { state: estadoConexao },
        }),
      });
      const { logger } = await import("@/lib/logger");
      const info = vi.spyOn(logger, "info");
      const response = await handler({ request, params: { instanceId: "inst-A" } });
      expect(response.status).toBe(200);
      // positivo: o evento foi reconhecido e observado (não descartado cedo)
      expect(info).toHaveBeenCalledWith("[evolution-webhook] connection.update observado", {
        shopId: "shop-1",
        state: estadoConexao,
      });
      // nenhuma escrita: nem update, nem insert/upsert, nem RPC de persistência
      expect(updateCalls).toEqual([]);
      // a única escrita é o registro de recebimento (log); nada em shops nem status
      expect(new Set(writeCalls.map((c) => c.table))).toEqual(new Set(["whatsapp_message_logs"]));
      expect(JSON.stringify(writeCalls)).not.toContain("whatsapp_status");
      // nenhuma RPC: o evento não persiste nada por função do banco
      expect(rpcCalls).toEqual([]);
    },
  );

  it("atualiza entrega quando a Evolution envia keyId no payload real de messages.update", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.update",
        instance: "inst-A",
        apikey: mockSecret,
        data: {
          keyId: "provider-message-1",
          messageId: "provider-message-1",
          remoteJid: "5511999999999@s.whatsapp.net",
          status: "DELIVERY_ACK",
          instanceId: "inst-A",
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "inst-A" } });

    expect(response.status).toBe(200);
    expect(updateCalls).toContainEqual({
      table: "whatsapp_messages",
      patch: expect.objectContaining({ status: "delivered" }),
    });
    expect(eqCalls).toContainEqual({
      table: "whatsapp_messages",
      column: "external_id",
      value: "provider-message-1",
    });
  });

  it("enfileira payload tenant-scoped sem despachar Sofia dentro do webhook", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("{}", { status: 202 }));
    vi.stubGlobal("fetch", fetcher);
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.upsert",
        instance: "inst-A",
        data: {
          messages: [
            {
              key: {
                id: "central-ext-1",
                remoteJid: "5511999999999@s.whatsapp.net",
                fromMe: false,
              },
              pushName: "Cliente Central",
              message: { conversation: "oi Sofia central" },
            },
          ],
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "inst-A" } });

    expect(response.status).toBe(200);
    expect(fetcher).not.toHaveBeenCalled();
    expect(sofiaCallCount).toBe(0);
    expect(rpcCalls).toContainEqual({
      name: "persist_whatsapp_message_with_sofia_outbox",
      params: expect.objectContaining({
        p_shop_id: "shop-1",
        p_conversation_id: "conv-1",
        p_sofia_idempotency_key: "evolution:inst-A:central-ext-1",
        p_sofia_payload: expect.objectContaining({
          event: "messages.upsert",
          instance: "inst-A",
        }),
      }),
    });
  });

  it("persiste todas as mensagens do lote e enfileira só a última por conversa", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.upsert",
        instance: "inst-A",
        data: {
          messages: [
            {
              key: { id: "batch-1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
              message: { conversation: "primeira parte" },
            },
            {
              key: { id: "batch-2", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
              message: { conversation: "segunda parte" },
            },
          ],
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "inst-A" } });
    const persists = rpcCalls.filter(
      (call) => call.name === "persist_whatsapp_message_with_sofia_outbox",
    );

    expect(response.status).toBe(200);
    expect(persists).toHaveLength(2);
    expect(persists[0]?.params).toMatchObject({
      p_external_id: "batch-1",
      p_sofia_idempotency_key: null,
      p_sofia_payload: null,
    });
    expect(persists[1]?.params).toMatchObject({
      p_external_id: "batch-2",
      p_sofia_idempotency_key: "evolution:inst-A:batch-2",
      p_sofia_payload: expect.objectContaining({ event: "messages.upsert" }),
    });
  });

  it("falha fechado com 500 quando a persistência transacional falha", async () => {
    persistRpcError = "database unavailable";
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.upsert",
        data: {
          messages: [
            {
              key: { id: "ext-db-fail", remoteJid: "5511999999999@s.whatsapp.net" },
              message: { conversation: "oi" },
            },
          ],
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "inst-A" } });

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Internal Server Error");
  });

  it("rejeita JSON malformado com 400", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: "{",
    });

    const response = await handler({ request, params: { instanceId: "inst-A" } });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Bad Request");
  });

  it("não revela se uma instância desconhecida existe", async () => {
    mockShop = null;
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/unknown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "messages.upsert", data: {} }),
    });

    const res = await handler({ request, params: { instanceId: "unknown" } });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
  });

  it("rejeita por content-length um payload acima do limite antes de consultar o tenant", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(mod.EVOLUTION_WEBHOOK_MAX_BYTES + 1),
      },
      body: "{}",
    });
    const response = await handler({ request, params: { instanceId: "inst-A" } });

    expect(response.status).toBe(413);
    expect(await response.text()).toBe("Payload Too Large");
  });

  it("rejeita payload real acima do limite mesmo sem content-length confiável", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/inst-A", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(mod.EVOLUTION_WEBHOOK_MAX_BYTES + 1),
    });
    const response = await handler({ request, params: { instanceId: "inst-A" } });

    expect(response.status).toBe(413);
    expect(await response.text()).toBe("Payload Too Large");
  });
});
