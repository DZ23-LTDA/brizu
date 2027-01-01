import { beforeEach, describe, expect, it, vi } from "vitest";

const { push, rpc, papeis } = vi.hoisted(() => ({
  push: vi.fn(async () => undefined),
  rpc: vi.fn(),
  papeis: vi.fn(),
}));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToUser: push }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc,
    from: () => ({
      select: () => ({
        eq: () => ({
          in: async (_coluna: string, quais: string[]) => {
            papeis(quais);
            return { data: [{ user_id: "gerente" }, { user_id: "quem-avisou" }], error: null };
          },
        }),
      }),
    }),
  },
}));

import { avisarEquipeDaAusencia } from "@/lib/agenda/aviso-de-ausencia.server";

const ausencia = {
  shop_id: "loja",
  dono: "dona",
  fuso: "America/Sao_Paulo",
  profissional: "Bia",
  tipo: "hoje",
  situacao: "ativa",
  inicio: "2026-01-15T03:00:00Z",
  fim: "2026-01-16T03:00:00Z",
  marcados: 3,
};

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: ausencia, error: null });
});

describe("aviso de ausência à equipe", () => {
  it("avisa quem opera a agenda, menos quem avisou, sem o motivo", async () => {
    await avisarEquipeDaAusencia("a1", "quem-avisou");
    expect(papeis).toHaveBeenCalledWith(["owner", "admin", "manager", "reception"]);
    expect(push.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual(["dona", "gerente"]);
    expect((push.mock.calls[0] as unknown[])[1]).toMatchObject({
      title: "Ausência na equipe",
      body: "Bia não vem hoje. 3 horários para resolver.",
    });
  });

  it("pedido de folga vai só à gestão", async () => {
    rpc.mockResolvedValue({
      data: { ...ausencia, tipo: "folga", situacao: "pedida" },
      error: null,
    });
    await avisarEquipeDaAusencia("a1", "quem-avisou");
    expect(papeis).toHaveBeenCalledWith(["owner", "admin", "manager"]);
    expect((push.mock.calls[0] as unknown[])[1]).toMatchObject({ title: "Pedido de folga" });
  });

  it("sem a ausência, ou com a leitura em erro, nada sai e nada estoura", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    await avisarEquipeDaAusencia("a1", "x");
    rpc.mockResolvedValueOnce({ data: null, error: { message: "fora do ar" } });
    await expect(avisarEquipeDaAusencia("a1", "x")).resolves.toBeUndefined();
    expect(push).not.toHaveBeenCalled();
  });
});
