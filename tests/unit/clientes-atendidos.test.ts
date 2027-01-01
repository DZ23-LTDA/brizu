import { beforeEach, expect, it, vi } from "vitest";

// O profissional procura entre quem já atendeu: ids da própria agenda, nomes pela função do banco.
const mocks = vi.hoisted(() => ({
  agenda: { data: [] as unknown[] | null, error: null as unknown },
  rpc: vi.fn(),
  filtro: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: string) => (mocks.filtro(tabela, coluna, valor), q),
        not: () => q,
        order: () => q,
        range: (de: number, ate: number) =>
          Promise.resolve({ ...mocks.agenda, data: mocks.agenda.data?.slice(de, ate + 1) ?? null }),
      };
      return q;
    },
  },
}));
const { clientesAtendidos, filtrarPorNome } = await import("@/lib/clientes/clientes-atendidos");

beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({
    data: [
      { id: "c2", name: "Zoé" },
      { id: "c1", name: "Átila" },
    ],
    error: null,
  });
  mocks.filtro.mockReset();
  mocks.agenda = {
    data: [{ client_id: "c1" }, { client_id: "c2" }, { client_id: "c1" }],
    error: null,
  };
});

it("cada pessoa uma vez, por nome e sem telefone", async () => {
  expect(await clientesAtendidos("pro-a")).toEqual([
    { id: "c1", name: "Átila", phone: null },
    { id: "c2", name: "Zoé", phone: null },
  ]);
  expect(mocks.filtro).toHaveBeenCalledExactlyOnceWith("appointments", "professional_id", "pro-a");
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("client_names_for_my_appointments", {
    _client_ids: ["c1", "c2"],
  });
});

it("quem nunca atendeu não consulta nomes; falha não vira lista vazia", async () => {
  mocks.agenda = { data: [], error: null };
  expect(await clientesAtendidos("pro-a")).toEqual([]);
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.agenda = { data: null, error: new Error("caiu") };
  await expect(clientesAtendidos("pro-a")).rejects.toThrow("caiu");
});

it("passa das mil linhas de uma resposta: o cliente antigo continua na busca", async () => {
  mocks.agenda = {
    data: [...Array.from({ length: 1000 }, () => ({ client_id: "c1" })), { client_id: "c2" }],
    error: null,
  };
  await clientesAtendidos("pro-a");
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("client_names_for_my_appointments", {
    _client_ids: ["c1", "c2"],
  });
});

it("filtra sem acento e sem caixa", async () => {
  const todos = await clientesAtendidos("pro-a");
  expect(filtrarPorNome(todos, " atila ").map((c) => c.id)).toEqual(["c1"]);
  expect(filtrarPorNome(todos, "")).toHaveLength(2);
});
