import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/plataforma/origem-do-pedido.server", () => ({
  origemDoPedido: () => ({ ip: null, navegador: null }),
}));

import { trocarDonaDaLoja } from "@/lib/plataforma/trocar-dona.server";

function adminQueRecusa(error: { code: string; message: string; details: string | null }) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { owner_id: "antes" }, error: null }) }),
      }),
    }),
    rpc: async () => ({ data: null, error }),
  } as never;
}

const pedido = {
  ator: "plataforma",
  atorEmail: null,
  shopId: "loja",
  novaDonaId: "nova",
  caminho: "trocar" as const,
};
const recusa = { code: "42501", message: "resgate_em_andamento" };

describe("troca de dona com a conta em recuperação", () => {
  it("diz até quando a troca fica bloqueada", async () => {
    const admin = adminQueRecusa({ ...recusa, details: "2026-12-31 14:00:00.123456+00" });
    await expect(trocarDonaDaLoja(admin, pedido)).rejects.toThrow(
      "Esta conta está em recuperação. A troca de dona fica bloqueada até 31/12/2026, para proteger a conta.",
    );
  });

  it("sem a data, não inventa uma", async () => {
    await expect(
      trocarDonaDaLoja(adminQueRecusa({ ...recusa, details: null }), pedido),
    ).rejects.toThrow(
      "Esta conta está em recuperação. A troca de dona fica bloqueada, para proteger a conta.",
    );
  });
});
