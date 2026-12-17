import { describe, it, expect, vi, beforeEach } from "vitest";
import { Route } from "../../src/routes/api/public/hooks/whatsapp-inbound";

vi.mock("../../src/lib/infra/rate-limit.server", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: vi.fn().mockReturnValue("127.0.0.1"),
  tooManyRequests: vi.fn().mockReturnValue(new Response("Too Many Requests", { status: 429 })),
}));

vi.mock("@/lib/atendimento/whatsapp-inbound.server", () => ({
  processWhatsAppInbound: vi.fn().mockResolvedValue({ ok: true }),
}));

/** Assinatura do handler POST exposto pela rota. */
type PostHandler = (ctx: { request: Request }) => Promise<Response>;

function postHandler(): PostHandler {
  return (Route.options.server as { handlers: { POST: PostHandler } }).handlers.POST;
}

describe("WhatsApp Inbound Webhook Security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DZ23_CONNECT_API_KEY = "super-secret-key";
  });

  it("should reject unauthorized requests", async () => {
    const handler = postHandler();
    const request = new Request("http://localhost/api/hooks/whatsapp", {
      method: "POST",
      headers: { "x-api-key": "wrong-key" },
    });

    const response = await handler({ request });
    expect(response.status).toBe(401);
  });

  it("should accept valid requests with correct API key", async () => {
    const handler = postHandler();
    const request = new Request("http://localhost/api/hooks/whatsapp", {
      method: "POST",
      headers: { "x-api-key": "super-secret-key" },
      body: JSON.stringify({
        from: "5511999999999",
        to: "5511888888888",
        body: "Hello",
        external_id: "msg_123",
      }),
    });

    const response = await handler({ request });
    expect(response.status).toBe(200);
  });
});
