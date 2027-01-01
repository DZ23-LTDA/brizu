import { beforeEach, describe, expect, it, vi } from "vitest";

// A pergunta "este número serve?" antes do SMS (20261124003513). Os limites e as respostas são provados no banco
// (tests/sql/endereco-segue-o-numero.sql); aqui, o que o servidor manda e o que ele devolve.

const m = vi.hoisted(() => ({
  endereco: "203.0.113.9",
  resposta: { data: "serve", error: null } as { data: unknown; error: null | { code: string } },
  rpc: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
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
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => ({}) }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc } }));
vi.mock("@/lib/infra/rate-limit.server", () => ({ getClientIp: () => m.endereco }));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: m.warn, error: m.error } }));

type Pergunta = (a: {
  data: { fone: string };
  context: { userId: string };
}) => Promise<"serve" | "nao_serve" | "muitas_tentativas">;
let perguntar: Pergunta;
const pergunta = { data: { fone: "5511933513099" }, context: { userId: "conta-1" } };

beforeEach(async () => {
  vi.resetModules();
  m.endereco = "203.0.113.9";
  m.resposta = { data: "serve", error: null };
  m.rpc.mockReset().mockImplementation(async () => m.resposta);
  m.warn.mockReset();
  m.error.mockReset();
  const modulo = await import("@/lib/conta/trocar-telefone.functions");
  perguntar = modulo.numeroServeParaTroca as unknown as Pergunta;
});

describe("numeroServeParaTroca", () => {
  it("manda a conta da sessão e o endereço de internet, e devolve a resposta do banco", async () => {
    for (const data of ["serve", "nao_serve", "muitas_tentativas"]) {
      m.resposta = { data, error: null };
      expect(await perguntar(pergunta)).toBe(data);
    }
    expect(m.rpc).toHaveBeenCalledWith("brizu_numero_serve_para_troca", {
      _conta: "conta-1",
      _fone: "5511933513099",
      _internet: "203.0.113.9",
    });
    expect(m.warn).not.toHaveBeenCalled();
  });

  it("sem o endereço do proxy: só o limite da conta, e um aviso só, sem dado de ninguém", async () => {
    m.endereco = "unknown";
    await perguntar(pergunta);
    await perguntar(pergunta);
    expect(m.rpc.mock.calls.map((c) => (c[1] as { _internet: string })._internet)).toEqual([
      "",
      "",
    ]);
    expect(m.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(m.warn.mock.calls)).not.toMatch(/conta-1|933513099/);
  });

  it("resposta desconhecida não libera o número, e erro do banco não vaza", async () => {
    m.resposta = { data: "outra", error: null };
    expect(await perguntar(pergunta)).toBe("nao_serve");
    m.resposta = { data: null, error: { code: "57014" } };
    await expect(perguntar(pergunta)).rejects.toThrow("Não conseguimos conferir o número agora.");
    expect(JSON.stringify(m.error.mock.calls)).not.toMatch(/conta-1|933513099/);
  });
});
