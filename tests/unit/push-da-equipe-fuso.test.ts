import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

// Aviso à equipe quando um horário é criado, remarcado ou cancelado: a hora é a da LOJA, e sem o
// fuso dela nada é enviado (a tela pode tentar de novo).

const m = vi.hoisted(() => ({ push: vi.fn(), sb: null as unknown, admin: null as unknown }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler: (h: unknown) => h,
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.admin;
  },
}));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToShop: m.push }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: () => Promise.resolve({ allowed: true }),
}));

const { notifyAppointmentFn } = await import("@/lib/infra/push.functions");
const avisar = () =>
  (notifyAppointmentFn as unknown as (a: unknown) => Promise<unknown>)({
    data: { shopId: "loja-m", appointmentId: "ag-1", kind: "created" },
    context: { userId: "u-1", supabase: m.sb },
  });

beforeEach(() => {
  m.push.mockReset().mockResolvedValue({ ok: true, sent: 1, failed: 0 });
  m.sb = makeSupabaseMock(
    {
      appointments: [
        {
          id: "ag-1",
          shop_id: "loja-m",
          starts_at: "2026-12-01T13:00:00Z",
          client: { name: "Ana" },
          service: { name: "Corte" },
        },
      ],
    },
    { gravar: true, rpc: { is_shop_member: () => true } },
  );
  m.admin = makeSupabaseMock(
    { shops: [{ id: "loja-m", timezone: "America/Manaus" }] },
    { gravar: true },
  );
});

describe("aviso à equipe sobre um horário", () => {
  it("a hora é a da loja", async () => {
    expect(await avisar()).toMatchObject({ ok: true });
    expect(m.push.mock.calls[0]![1].body).toContain("01/12/2026, 09:00");
  });

  it("sem ler o fuso da loja: não envia e deixa tentar de novo", async () => {
    m.admin = makeSupabaseMock(
      { shops: [] },
      { gravar: true, erros: { "shops.select": { message: "fora" } } },
    );
    expect(await avisar()).toEqual({ ok: false, error: "read_failed", repetivel: true });
    expect(m.push).not.toHaveBeenCalled();
  });
});
