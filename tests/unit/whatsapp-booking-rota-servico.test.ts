/**
 * Rota /api/whatsapp/booking: leitura da duração do serviço.
 * - erro do banco (rede, 5xx, tempo esgotado) = falha temporária (503), nunca
 *   "serviço inexistente" (404), que o conector trataria como erro permanente;
 * - só a ausência da linha é SERVICE_NOT_FOUND;
 * - o prazo total do agendamento conta desde a entrada da rota (inclui a leitura).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

// Mock único do Supabase em modo estrito (correção 11): o serviço é lido da
// tabela `services` pelos filtros reais (id + loja). O mesmo id de serviço em
// OUTRA loja, com outra duração, prova que a rota filtra pela loja do pedido.
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  executar: vi.fn(),
  agora: 1_000,
  limites: { prazoQualquerMs: 20_000, totalMs: 25_000 },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/realtime/whatsapp-booking.server", () => ({
  executeWhatsAppBooking: estado.executar,
  limites: estado.limites,
  relogio: { agora: () => estado.agora },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { Route } from "@/routes/api/whatsapp/booking";

type Post = (ctx: { request: Request }) => Promise<Response>;
const post = (Route.options.server as { handlers: { POST: Post } }).handlers.POST;

const SEGREDO = "segredo-de-teste-local";
const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA_LOJA = "33333333-3333-4333-8333-333333333333";
const SERVICO = "22222222-2222-4222-8222-222222222222";

function montar(
  servicos: Array<Record<string, unknown>> = [
    { id: SERVICO, shop_id: LOJA, duration_minutes: 45, professional_services: [] },
    { id: SERVICO, shop_id: OUTRA_LOJA, duration_minutes: 90, professional_services: [] },
  ],
  erro?: { message: string; code?: string },
): void {
  estado.sb = makeSupabaseMock(
    { services: servicos },
    { gravar: true, erros: erro ? { "services.select": erro } : {} },
  );
}
function pedido(): Request {
  return new Request("http://localhost/api/whatsapp/booking", {
    method: "POST",
    headers: { "content-type": "application/json", "x-whatsapp-secret": SEGREDO },
    body: JSON.stringify({
      shop_id: LOJA,
      service_id: SERVICO,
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
    montar();
    estado.executar
      .mockReset()
      .mockResolvedValue({ ok: true, appointmentId: "ag-1", message: "ok" });
  });
  afterEach(() => {
    process.env.WHATSAPP_WEBHOOK_SECRET = antes;
  });

  it("erro do banco antes do tempo-limite: 503 temporário, não 404", async () => {
    montar(undefined, { message: "fetch failed", code: "" });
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
    montar(undefined, { message: "permission denied", code: "42501" });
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
    montar([]);
    const r = await post({ request: pedido() });
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: "SERVICE_NOT_FOUND" });
  });

  it("serviço que só existe em OUTRA loja: 404, sem reservar", async () => {
    montar([{ id: SERVICO, shop_id: OUTRA_LOJA, duration_minutes: 90, professional_services: [] }]);
    const r = await post({ request: pedido() });
    expect(r.status).toBe(404);
    expect(estado.executar).not.toHaveBeenCalled();
  });

  it("a leitura do serviço filtra por id E loja e leva o sinal de tempo-limite", async () => {
    await post({ request: pedido() });
    expect(estado.sb!.chamadas).toEqual([
      expect.objectContaining({
        tabela: "services",
        operacao: "select",
        filtros: expect.arrayContaining([
          ["eq", "id", SERVICO],
          ["eq", "shop_id", LOJA],
          ["abortSignal", "", null],
        ]),
      }),
    ]);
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
