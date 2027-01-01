import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Erro do banco ao ler os dias fechados NÃO pode virar "nenhum dia fechado":
 * tem de sair como INCERTO, para a rota mostrar o aviso de dias não confirmados.
 */

type Resposta = { data: unknown; error: { code: string } | null };
const respostas: { loja: Resposta; expediente: Resposta; especiais: Resposta } = {
  loja: { data: { id: "loja-1" }, error: null },
  expediente: { data: [], error: null },
  especiais: { data: [], error: null },
};

function consulta(resp: () => Resposta) {
  const q = {
    select: () => q,
    eq: () => q,
    gte: () => q,
    abortSignal: () => q,
    maybeSingle: () => Promise.resolve(resp()),
    then: (ok: (r: Resposta) => unknown, falha?: (e: unknown) => unknown) =>
      Promise.resolve(resp()).then(ok, falha),
  };
  return q;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) =>
      consulta(() =>
        tabela === "shops"
          ? respostas.loja
          : tabela === "business_hours"
            ? respostas.expediente
            : respostas.especiais,
      ),
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  getClientIp: () => "1.2.3.4",
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));

const { _limparCacheDiasFechados, resolverDiasFechadosComEstado } =
  await import("@/lib/agenda/expediente/dias-fechados.functions");
const { consultarDiasFechados } =
  await import("@/lib/agenda/expediente/dias-fechados-consulta.server");

const SEG_A_SEX = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  closed: false,
  opens_at: "09:00",
  closes_at: "18:00",
}));

describe("dias fechados: erro do banco vira incerto", () => {
  beforeEach(() => {
    _limparCacheDiasFechados();
    respostas.loja = { data: { id: "loja-1" }, error: null };
    respostas.expediente = { data: SEG_A_SEX, error: null };
    respostas.especiais = { data: [], error: null };
  });

  it("domingo fechado na semana e aberto numa data: a data vai junto, também no cache", async () => {
    respostas.especiais = { data: [{ dia: "2026-12-27" }], error: null };
    const esperado = { dias: [0, 6], abertas: ["2026-12-27"], incerto: false };
    expect(await resolverDiasFechadosComEstado("loja", consultarDiasFechados)).toEqual(esperado);
    respostas.especiais = { data: [], error: null };
    expect(await resolverDiasFechadosComEstado("loja", consultarDiasFechados)).toEqual(esperado);
  });

  it("erro ao ler os dias especiais é incerto, para não desabilitar um dia que abre", async () => {
    respostas.especiais = { data: null, error: { code: "57014" } };
    expect(await resolverDiasFechadosComEstado("loja", consultarDiasFechados)).toEqual({
      dias: [],
      incerto: true,
    });
  });

  it("expediente lido: dias confirmados (sábado e domingo fechados)", async () => {
    const r = await resolverDiasFechadosComEstado("loja", consultarDiasFechados);
    expect(r).toEqual({ dias: [0, 6], incerto: false });
  });

  it("erro ao ler business_hours: incerto, nunca lista vazia confirmada", async () => {
    respostas.expediente = { data: null, error: { code: "57014" } };
    const r = await resolverDiasFechadosComEstado("loja", consultarDiasFechados);
    expect(r).toEqual({ dias: [], incerto: true });
  });

  it("erro ao ler a loja: incerto", async () => {
    respostas.loja = { data: null, error: { code: "08006" } };
    const r = await resolverDiasFechadosComEstado("loja", consultarDiasFechados);
    expect(r.incerto).toBe(true);
  });

  it("erro não fica no cache: a próxima leitura que funciona é confirmada", async () => {
    respostas.expediente = { data: null, error: { code: "57014" } };
    expect((await resolverDiasFechadosComEstado("loja", consultarDiasFechados)).incerto).toBe(true);
    respostas.expediente = { data: SEG_A_SEX, error: null };
    expect(await resolverDiasFechadosComEstado("loja", consultarDiasFechados)).toEqual({
      dias: [0, 6],
      incerto: false,
    });
  });

  it("loja inexistente: lista vazia CONFIRMADA (não é incerto)", async () => {
    respostas.loja = { data: null, error: null };
    const r = await resolverDiasFechadosComEstado("nao-existe", consultarDiasFechados);
    expect(r).toEqual({ dias: [], incerto: false });
  });

  it("consulta rejeitada e tempo esgotado: incerto", async () => {
    const rejeita = await resolverDiasFechadosComEstado("a", () =>
      Promise.reject(new Error("banco fora")),
    );
    expect(rejeita).toEqual({ dias: [], incerto: true });
    const nunca = await resolverDiasFechadosComEstado("b", () => new Promise(() => {}), 10);
    expect(nunca).toEqual({ dias: [], incerto: true });
  });

  it("limite por IP atingido: incerto", async () => {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false } as Awaited<
      ReturnType<typeof checkRateLimit>
    >);
    const r = await resolverDiasFechadosComEstado("loja", consultarDiasFechados);
    expect(r.incerto).toBe(true);
  });
});
