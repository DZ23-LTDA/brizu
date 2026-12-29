import { beforeEach, describe, expect, it, vi } from "vitest";

// O push que a gestão recebe quando um profissional bloqueia a própria agenda: quem recebe, e o que NÃO vai nele.
const m = vi.hoisted(() => ({
  bloqueio: null as unknown,
  erro: null as unknown,
  equipe: [] as Array<{ user_id: string }>,
  papeis: [] as string[],
  push: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: m.log }));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToUser: m.push }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: m.bloqueio, error: m.erro }),
        in: async (_coluna: string, papeis: string[]) => {
          m.papeis = papeis;
          return { data: m.equipe, error: null };
        },
      };
      return q;
    },
  },
}));

const { avisarGestaoDoBloqueio } = await import("@/lib/agenda/aviso-de-bloqueio.server");

beforeEach(() => {
  vi.clearAllMocks();
  m.erro = null;
  m.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
  m.equipe = [{ user_id: "gerente" }, { user_id: "dona" }];
  m.bloqueio = {
    shop_id: "loja-a",
    starts_at: "2027-01-05T17:00:00Z",
    ends_at: "2027-01-05T21:00:00Z",
    title: "Atestado",
    reason: "consulta no cardiologista",
    professional: { name: "Bia" },
    shop: { owner_id: "dona", timezone: "America/Sao_Paulo" },
  };
});

describe("aviso à gestão", () => {
  it("vai uma vez para cada pessoa da gestão, com quem e quando", async () => {
    await avisarGestaoDoBloqueio("b1", "bia");
    expect(m.papeis).toEqual(["owner", "admin", "manager"]);
    expect(m.push.mock.calls.map((c) => c[0]).sort()).toEqual(["dona", "gerente"]);
    expect(m.push.mock.calls[0]![1]).toMatchObject({
      title: "Bloqueio na agenda da equipe",
      body: "Bia, 05/01/2027, 14:00 às 18:00",
      url: "/escolher-contexto?loja=loja-a&tela=agenda",
    });
  });

  it("o motivo e o detalhe não vão na notificação (dado de saúde na tela bloqueada)", async () => {
    await avisarGestaoDoBloqueio("b1", "bia");
    expect(JSON.stringify(m.push.mock.calls)).not.toMatch(/atestado|cardiologista/i);
  });

  it("quem é da gestão e atende não recebe aviso do próprio bloqueio", async () => {
    await avisarGestaoDoBloqueio("b1", "gerente");
    expect(m.push.mock.calls.map((c) => c[0])).toEqual(["dona"]);
  });

  it("falha de leitura ou de envio fica no log e não vira erro para quem bloqueou", async () => {
    m.push.mockRejectedValueOnce(new Error("push fora"));
    await expect(avisarGestaoDoBloqueio("b1", "bia")).resolves.toBeUndefined();
    expect(m.push).toHaveBeenCalledTimes(2);
    expect(m.log.warn).toHaveBeenCalledTimes(1);
    m.erro = { message: "banco fora" };
    await expect(avisarGestaoDoBloqueio("b1", "bia")).resolves.toBeUndefined();
    expect(m.log.error).toHaveBeenCalledTimes(1);
  });
});
