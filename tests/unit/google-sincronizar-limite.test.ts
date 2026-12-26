import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

// A sincronização pedida pela tela escreve no Google do profissional: teto por conta (R64, V2).
const m = vi.hoisted(() => ({ permite: true, chaves: [] as string[], google: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string) => {
    m.chaves.push(chave);
    return { allowed: m.permite, count: 1, retryAfter: 0 };
  },
}));
vi.mock("@/lib/google/google-calendar.server", () => ({ upsertEventForAppointment: m.google }));

const { syncAppointmentToGoogle } = await import("@/lib/google/google-calendar.functions");
const sincronizar = () =>
  (syncAppointmentToGoogle as unknown as (a: unknown) => Promise<unknown>)({
    data: { appointmentId: "ag-1" },
    context: {
      userId: "u-1",
      supabase: makeSupabaseMock(
        { appointments: [{ id: "ag-1", shop_id: "loja-1", professional_id: "p-1" }] },
        { gravar: true, rpc: { is_shop_member: () => true, is_shop_staff: () => true } },
      ),
    },
  });

beforeEach(() => {
  m.permite = true;
  m.chaves = [];
  m.google.mockReset().mockResolvedValue({ ok: true });
});

describe("sincronizar com o Google pela tela", () => {
  it("dentro do teto: sincroniza", async () => {
    expect(await sincronizar()).toEqual({ ok: true });
    expect(m.google).toHaveBeenCalledWith("ag-1", "loja-1");
    expect(m.chaves).toEqual(["google:sincronizar:conta:u-1"]);
  });

  it("passou do teto: não chama o Google e diz o motivo", async () => {
    m.permite = false;
    expect(await sincronizar()).toEqual({ ok: false, reason: "limite_por_minuto" });
    expect(m.google).not.toHaveBeenCalled();
  });
});
