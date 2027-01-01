import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, txt, espera } = vi.hoisted(() => ({ rpc: vi.fn(), txt: vi.fn(), espera: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string, args: unknown) => {
      const resposta = rpc(nome, args) as Promise<unknown>;
      return {
        abortSignal: (sinal: AbortSignal) => {
          espera(nome, sinal);
          return resposta;
        },
      };
    },
  },
}));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolveTxt = txt;
    cancel = vi.fn();
  },
}));

import { reconferirDominios } from "@/lib/loja/reconferir-dominios.server";

const fila = [
  { id: "1", dominio: "certo.com", codigo: "a" },
  { id: "2", dominio: "sumiu.com", codigo: "b" },
  { id: "3", dominio: "instavel.com", codigo: "c" },
];

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockImplementation(async (nome: string) =>
    nome === "brizu_dominios_a_reconferir" ? { data: fila, error: null } : { error: null },
  );
  txt.mockImplementation(async (nome: string) => {
    if (nome === "_brizu.certo.com") return [["brizu-verificacao=a"]];
    throw Object.assign(new Error("dns"), {
      code: nome === "_brizu.sumiu.com" ? "ENOTFOUND" : "ETIMEOUT",
    });
  });
});

describe("reconferência dos domínios", () => {
  it("separa TXT certo, TXT que sumiu e DNS sem resposta", async () => {
    expect(await reconferirDominios()).toEqual({ conferidos: 3, falhas: 0 });
    const gravados = rpc.mock.calls.filter(([n]) => n === "brizu_dominio_reconferido");
    expect(gravados.map(([, a]) => a)).toEqual([
      { _id: "1", _codigo: "a", _resultado: "ok" },
      { _id: "2", _codigo: "b", _resultado: "falhou" },
      { _id: "3", _codigo: "c", _resultado: "sem_resposta" },
    ]);
  });

  it("ler a fila e gravar têm prazo", async () => {
    await reconferirDominios();
    for (const nome of ["brizu_dominios_a_reconferir", "brizu_dominio_reconferido"])
      expect(espera).toHaveBeenCalledWith(nome, expect.any(AbortSignal));
  });

  it("gravação que falha é contada, e a fila segue", async () => {
    rpc.mockImplementation(async (nome: string) =>
      nome === "brizu_dominios_a_reconferir"
        ? { data: fila, error: null }
        : { error: { code: "XX000" } },
    );
    expect(await reconferirDominios()).toEqual({ conferidos: 0, falhas: 3 });
  });

  it("o lote tem tempo máximo: o que sobra fica para a próxima hora, sem mudar", async () => {
    vi.useFakeTimers();
    txt.mockImplementation(async () => {
      vi.advanceTimersByTime(61_000);
      return [["brizu-verificacao=a"]];
    });
    expect(await reconferirDominios()).toEqual({ conferidos: 1, falhas: 0 });
    expect(rpc.mock.calls.filter(([n]) => n === "brizu_dominio_reconferido")).toHaveLength(1);
    vi.useRealTimers();
  });

  it("não ler a fila é falha, não é fila vazia", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    expect(await reconferirDominios()).toEqual({ conferidos: 0, falhas: 1 });
  });
});
