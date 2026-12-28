import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Cancelar pacote vendido (R59 item 13, migração 20261124003125): só a gestão cancela. Para quem
 * não tem a política, a RLS não dá erro, o UPDATE só não acha a linha. O cancelClientPackage
 * real confere a linha gravada e recusa em vez de responder "ok" sem ter cancelado.
 * Só o cliente Supabase da sessão é simulado.
 */

const PACOTE = "11111111-1111-4111-8111-111111111111";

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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const { cancelClientPackage } = await import("@/lib/financeiro/packages.functions");

type Resposta = { data: unknown; error: unknown };
const chamadas: Array<{ tabela: string; passos: Array<[string, unknown[]]> }> = [];

function sessao(resposta: Resposta) {
  return {
    from: (tabela: string) => {
      const registro = { tabela, passos: [] as Array<[string, unknown[]]> };
      chamadas.push(registro);
      const q: Record<string, unknown> = {};
      for (const m of ["update", "eq", "neq", "select"]) {
        q[m] = (...args: unknown[]) => {
          registro.passos.push([m, args]);
          return q;
        };
      }
      q.then = (ok: (v: Resposta) => unknown, falha?: (e: unknown) => unknown) =>
        Promise.resolve(resposta).then(ok, falha);
      return q;
    },
  };
}

const cancelar = (resposta: Resposta) =>
  (cancelClientPackage as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>)({
    data: { clientPackageId: PACOTE },
    context: { supabase: sessao(resposta) },
  });

beforeEach(() => {
  chamadas.length = 0;
});

describe("cancelar pacote vendido", () => {
  it("a gestão cancela: grava só o status e confere a linha que voltou", async () => {
    await expect(cancelar({ data: [{ id: PACOTE }], error: null })).resolves.toEqual({ ok: true });
    expect(chamadas).toEqual([
      {
        tabela: "client_packages",
        passos: [
          ["update", [{ status: "canceled" }]],
          ["eq", ["id", PACOTE]],
          ["neq", ["status", "canceled"]],
          ["select", ["id"]],
        ],
      },
    ]);
  });

  it("chamada duas vezes: a segunda é recusada e não responde que cancelou", async () => {
    await expect(cancelar({ data: [{ id: PACOTE }], error: null })).resolves.toEqual({ ok: true });
    // o filtro do status já não acha a linha
    await expect(cancelar({ data: [], error: null })).rejects.toThrow("já estava cancelado");
    expect(
      chamadas.every((c) => c.passos.some(([m, a]) => m === "neq" && a[1] === "canceled")),
    ).toBe(true);
  });

  it("sem a política (recepção, profissional, outra loja): nenhuma linha volta e recusa", async () => {
    await expect(cancelar({ data: [], error: null })).rejects.toThrow(
      "Não foi possível cancelar: o pacote já estava cancelado, não foi encontrado ou só a gestão do estabelecimento pode cancelar.",
    );
  });

  it("resposta sem linhas (null) também recusa", async () => {
    await expect(cancelar({ data: null, error: null })).rejects.toThrow(
      "só a gestão do estabelecimento pode cancelar",
    );
  });

  it("erro do banco sobe como veio", async () => {
    const erro = { code: "42501", message: "permission denied for table client_packages" };
    await expect(cancelar({ data: null, error: erro })).rejects.toBe(erro);
  });
});
