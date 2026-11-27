/**
 * Rota /api/whatsapp/booking: leitura da duração do serviço.
 * - erro do banco (rede, 5xx, tempo esgotado) = falha temporária (503), nunca
 *   "serviço inexistente" (404), que o conector trataria como erro permanente;
 * - só a ausência da linha é SERVICE_NOT_FOUND;
 * - o prazo total do agendamento conta desde a entrada da rota (inclui a leitura).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  resposta: { data: { duration_minutes: 45 } as unknown, error: null as unknown },
  executar: vi.fn(),
  agora: 1_000,
  limites: { prazoQualquerMs: 20_000, totalMs: 25_000 },
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "abortSignal"]) q[m] = () => q;
  q.maybeSingle = async () => estado.resposta;
  return { supabaseAdmin: { from: () => q } };
});
vi.mock("@/lib/realtime/whatsapp-booking.server", () => ({
  executeWhatsAppBooking: estado.executar,
  limites: estado.limites,
  relogio: { agora: () => estado.agora },
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { Route } from "@/routes/api/whatsapp/booking";

type Post = (ctx: { request: Request }) => Promise<Response>;
const post = (Route.options.server as { handlers: { POST: Post } }).handlers.POST;

const SEGREDO = "segredo-de-teste-local";
function pedido(): Request {
  return new Request("http://localhost/api/whatsapp/booking", {
    method: "POST",
    headers: { "content-type": "application/json", "x-whatsapp-secret": SEGREDO },
    body: JSON.stringify({
      shop_id: "11111111-1111-4111-8111-111111111111",
      service_id: "22222222-2222-4222-8222-222222222222",
      professional_id: "any",
      date: "2026-12-01",
      time: "10:00",
      guest: { name: "Cliente Teste", phone: "11999990000" },
      conversation_id: "conversa-teste-1",
    }),
  });
}

describe("rota do agendamento pelo WhatsApp — duração do serviço", () => {
  const antes = process.env.WHATSAPP_WEBHOOK_SECRET;
  beforeEach(() => {
    process.env.WHATSAPP_WEBHOOK_SECRET = SEGREDO;
    estado.resposta = { data: { duration_minutes: 45 }, error: null };
    estado.executar
      .mockReset()
      .mockResolvedValue({ ok: true, appointmentId: "ag-1", message: "ok" });
  });
  afterEach(() => {
    process.env.WHATSAPP_WEBHOOK_SECRET = antes;
  });

  it("erro do banco antes do tempo-limite: 503 temporário, não 404", async () => {
    estado.resposta = { data: null, error: { message: "fetch failed", code: "" } };
    const r = await post({ request: pedido() });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: "TEMPORARILY_UNAVAILABLE" });
    expect(estado.executar).not.toHaveBeenCalled();
  });

  it("leitura da duração volta depois do prazo total: 503 e não inicia a reserva", async () => {
    const real = performance.now.bind(performance);
    let chamadas = 0;
    // 1ª e 2ª leituras (início e orçamento da leitura) normais; depois, o
    // relógio já passou do prazo total
    const espia = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (chamadas++ < 2 ? real() : real() + 30_000));
    try {
      const r = await post({ request: pedido() });
      expect(r.status).toBe(503);
      expect(estado.executar).not.toHaveBeenCalled();
    } finally {
      espia.mockRestore();
    }
  });

  it("corpo que não chega: 503 dentro do prazo total, sem reservar", async () => {
    estado.limites.totalMs = 80;
    try {
      // corpo que nunca termina: o stream é CANCELADO no corte (não fica vivo)
      let cancelado = false;
      const corpo = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"shop_id":'));
        },
        cancel() {
          cancelado = true;
        },
      });
      const req = new Request("http://localhost/api/whatsapp/booking", {
        method: "POST",
        headers: { "content-type": "application/json", "x-whatsapp-secret": SEGREDO },
        body: corpo,
        duplex: "half",
      } as RequestInit);
      const t0 = Date.now();
      const r = await post({ request: req });
      expect(r.status).toBe(503);
      expect(Date.now() - t0).toBeLessThan(2_000);
      expect(cancelado).toBe(true);
      expect(estado.executar).not.toHaveBeenCalled();
    } finally {
      estado.limites.totalMs = 25_000;
    }
  });

  it("erro permanente na leitura do serviço (ex.: 42501): 400, não 503", async () => {
    estado.resposta = { data: null, error: { message: "permission denied", code: "42501" } };
    const r = await post({ request: pedido() });
    expect(r.status).toBe(400);
  });

  it("corpo acima do teto de tamanho: 400 sem ler o resto", async () => {
    const req = new Request("http://localhost/api/whatsapp/booking", {
      method: "POST",
      headers: { "content-type": "application/json", "x-whatsapp-secret": SEGREDO },
      body: "x".repeat(20 * 1024),
    });
    const r = await post({ request: req });
    expect(r.status).toBe(400);
  });

  it("serviço inexistente (sem linha): 404", async () => {
    estado.resposta = { data: null, error: null };
    const r = await post({ request: pedido() });
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: "SERVICE_NOT_FOUND" });
  });

  it("falha temporária do fluxo (internal_error) responde 503, não 400", async () => {
    estado.executar.mockResolvedValue({
      ok: false,
      error: "internal_error",
      message: "tente de novo",
    });
    const r = await post({ request: pedido() });
    expect(r.status).toBe(503);
  });

  it("recusa do pedido (validation_error) continua 400", async () => {
    estado.executar.mockResolvedValue({ ok: false, error: "validation_error", message: "x" });
    const r = await post({ request: pedido() });
    expect(r.status).toBe(400);
  });

  it("o prazo total começa na entrada da rota (passa o início ao fluxo)", async () => {
    const antes = performance.now();
    const r = await post({ request: pedido() });
    expect(r.status).toBe(201);
    expect(estado.executar).toHaveBeenCalledWith(expect.anything(), 45, {
      inicio: expect.any(Number),
    });
    const inicio = (estado.executar.mock.calls[0] as unknown[])[2] as { inicio: number };
    // capturado antes do handler fazer qualquer trabalho
    expect(inicio.inicio).toBeGreaterThanOrEqual(antes);
    expect(inicio.inicio).toBeLessThanOrEqual(performance.now());
  });
});
