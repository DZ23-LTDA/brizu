import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Achado ALTO C da pré-homologação: o cancelamento pelo QR do check-in
 * (cancelByToken) conferia só o status e chamava cancel_appointment como
 * service_role, sem janela, taxa ou pagamento online. Agora ele só chama
 * brizu_cancelar_pelo_checkin, que aplica no banco a mesma regra do /horario
 * (supabase/verificacoes/cancelar-pelo-checkin.sql prova a regra). Aqui: a
 * função do servidor não cancela por fora e devolve o motivo do banco.
 */
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  limite: vi.fn(),
  fetch: vi.fn(),
  ambiente: {} as Record<string, string>,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context?: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("https://x") }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: (...a: unknown[]) => m.limite(...a),
  getClientIp: () => "203.0.113.9",
}));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (nome: string) => m.ambiente[nome],
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (...a: unknown[]) => m.rpc(...a),
    from: (...a: unknown[]) => m.from(...a),
  },
}));

const { cancelByToken } = await import("@/lib/agenda-v2.functions");
const TOKEN = "a".repeat(64);
const cancelar = (token = TOKEN) =>
  (cancelByToken as unknown as (a: { data: unknown }) => Promise<Record<string, unknown>>)({
    data: { token },
  });

beforeEach(() => {
  m.rpc.mockReset();
  m.from.mockReset().mockReturnValue({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: { id: "apt-1", starts_at: "2026-12-30T12:00:00Z" } }),
      }),
    }),
  });
  m.limite.mockReset().mockResolvedValue({ allowed: true });
  m.fetch.mockReset().mockResolvedValue(new Response(null));
  m.ambiente = {};
  vi.stubGlobal("fetch", m.fetch);
});

describe("cancelar pelo QR do check-in", () => {
  it.each(["janela", "pago_online", "iniciado", "loja_indisponivel"])(
    "o banco recusa (%s): devolve o motivo, não cancela por fora nem avisa",
    async (motivo) => {
      m.ambiente.N8N_CHECKIN_WEBHOOK_URL = "https://n8n.invalid/hook";
      m.rpc.mockResolvedValue({ data: motivo, error: null });
      expect(await cancelar()).toEqual({ ok: false, error: motivo });
      // só a função com a regra; cancel_appointment direto nunca
      expect(m.rpc.mock.calls).toEqual([["brizu_cancelar_pelo_checkin", { _token: TOKEN }]]);
      expect(m.fetch).not.toHaveBeenCalled();
    },
  );

  it("cancelado: ok e avisa o n8n com o horário", async () => {
    m.ambiente.N8N_CHECKIN_WEBHOOK_URL = "https://n8n.invalid/hook";
    m.rpc.mockResolvedValue({ data: "cancelado", error: null });
    expect(await cancelar()).toEqual({ ok: true, already: false, status: "canceled" });
    expect(m.rpc).toHaveBeenCalledTimes(1);
    const corpo = JSON.parse(String(m.fetch.mock.calls[0]![1].body));
    expect(corpo).toMatchObject({
      event: "appointment.cancelled_by_client",
      appointment_id: "apt-1",
    });
  });

  it("já cancelado, token inválido e encerrado: as respostas de antes para a tela", async () => {
    m.rpc.mockResolvedValueOnce({ data: "ja_cancelado", error: null });
    expect(await cancelar()).toEqual({ ok: true, already: true, status: "canceled" });
    m.rpc.mockResolvedValueOnce({ data: "invalido", error: null });
    expect(await cancelar()).toEqual({ ok: false, error: "not_found" });
    m.rpc.mockResolvedValueOnce({ data: "encerrado", error: null });
    expect(await cancelar()).toEqual({ ok: false, error: "already_closed" });
    m.rpc.mockResolvedValueOnce({ data: "falhou", error: null });
    expect(await cancelar()).toEqual({ ok: false, error: "cancel_failed" });
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it("a leitura do horário falha: não cancela (o aviso ao n8n não se perde depois)", async () => {
    m.from.mockReturnValue({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "fora" } }) }),
      }),
    });
    m.rpc.mockResolvedValue({ data: "cancelado", error: null });
    await expect(cancelar()).rejects.toBeTruthy();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("erro do banco não vira sucesso", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(cancelar()).rejects.toBeTruthy();
  });

  it("limite de tentativas: nem chega ao banco", async () => {
    m.limite.mockResolvedValue({ allowed: false });
    await expect(cancelar()).rejects.toThrow(/Muitas tentativas/);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
