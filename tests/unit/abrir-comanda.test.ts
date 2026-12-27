import { beforeEach, describe, expect, it, vi } from "vitest";

// A comanda DO atendimento (migração 20261124003148) e a lista de "Nova comanda": só os atendimentos de
// hoje, no dia da loja, que ainda não têm comanda viva.

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  respostas: {} as Record<string, { data: unknown; error: unknown }>,
  filtros: [] as Array<[string, string, string, unknown]>,
}));

vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: (tabela: string) => {
      const filtro = (op: string) => (coluna: string, valor: unknown) => {
        mocks.filtros.push([tabela, op, coluna, valor]);
        return q;
      };
      const q = {
        select: () => q,
        eq: filtro("eq"),
        in: filtro("in"),
        gte: filtro("gte"),
        lt: filtro("lt"),
        order: () => q,
        then: (ok: (v: unknown) => unknown) => Promise.resolve(mocks.respostas[tabela]).then(ok),
      };
      return q;
    },
  },
}));

const { abrirComandaDoAtendimento, atendimentosDeHojeSemComanda } =
  await import("@/lib/financeiro/abrir-comanda");

const atendimento = (id: string) => ({
  id,
  starts_at: "2026-10-31T23:30:00Z",
  client: { name: id },
  service: { name: "Corte" },
});

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.respostas = {};
  mocks.filtros = [];
  vi.useRealTimers();
});

describe("abrirComandaDoAtendimento", () => {
  it("sem o valor final (F1, 20261124003200): avisa a tela para pedi-lo, sem erro técnico", async () => {
    mocks.rpc.mockResolvedValue({
      data: [{ ok: false, comanda_id: null, situacao: null, reason: "preco_a_confirmar" }],
      error: null,
    });
    const r = await abrirComandaDoAtendimento("loja", "ag");
    expect(r).toMatchObject({ ok: false, faltaValorFinal: true });
    expect(r).toHaveProperty("mensagem", expect.stringContaining("ainda não tem o valor final"));
  });

  it.each(["nova", "ja_aberta", "ja_fechada"])("%s: devolve a comanda", async (situacao) => {
    mocks.rpc.mockResolvedValue({
      data: [{ ok: true, comanda_id: "com-1", situacao, reason: null }],
      error: null,
    });
    expect(await abrirComandaDoAtendimento("loja", "ag")).toEqual({
      ok: true,
      comandaId: "com-1",
      situacao,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_abrir_comanda_do_atendimento", {
      _shop_id: "loja",
      _appointment_id: "ag",
    });
  });

  it.each([
    [
      { data: [{ ok: false, comanda_id: null, reason: "atendimento_sem_cobranca" }], error: null },
      "Este atendimento foi cancelado ou marcado como falta, e não abre comanda.",
    ],
    [
      { data: null, error: { code: "42501", message: "forbidden" } },
      "Você não tem permissão para abrir a comanda neste estabelecimento.",
    ],
    [{ data: [], error: null }, "Não foi possível abrir a comanda. Tente de novo."],
  ])("recusa vira frase em português", async (resposta, mensagem) => {
    mocks.rpc.mockResolvedValue(resposta);
    expect(await abrirComandaDoAtendimento("loja", "ag")).toEqual({ ok: false, mensagem });
  });
});

describe("atendimentosDeHojeSemComanda", () => {
  it("tira os que já têm comanda e lê o dia da loja, mesmo depois das 21h", async () => {
    // 22:30 de 31/10 em Brasília; em UTC já é 01/11
    vi.useFakeTimers({ now: new Date("2026-11-01T01:30:00Z") });
    mocks.respostas = {
      appointments: { data: [atendimento("a"), atendimento("b")], error: null },
      comandas: { data: [{ appointment_id: "a" }], error: null },
    };
    const r = await atendimentosDeHojeSemComanda("loja", "America/Sao_Paulo");
    expect(r?.map((a) => a.id)).toEqual(["b"]);
    expect(mocks.filtros).toEqual([
      ["appointments", "eq", "shop_id", "loja"],
      ["appointments", "in", "status", ["pending", "confirmed", "completed"]],
      ["appointments", "gte", "starts_at", "2026-10-31T03:00:00.000Z"],
      ["appointments", "lt", "starts_at", "2026-11-01T03:00:00.000Z"],
      ["comandas", "eq", "shop_id", "loja"],
      ["comandas", "in", "status", ["open", "closed"]],
      ["comandas", "in", "appointment_id", ["a", "b"]],
    ]);
  });

  it("loja de Manaus: o dia é o de lá, mesmo quando em Brasília já virou", async () => {
    // 23:30 de 24/12 em Manaus; em Brasília já é 25/12
    vi.useFakeTimers({ now: new Date("2026-12-25T03:30:00Z") });
    mocks.respostas = { appointments: { data: [], error: null } };
    await atendimentosDeHojeSemComanda("loja", "America/Manaus");
    expect(mocks.filtros).toContainEqual([
      "appointments",
      "gte",
      "starts_at",
      "2026-12-24T04:00:00.000Z",
    ]);
    expect(mocks.filtros).toContainEqual([
      "appointments",
      "lt",
      "starts_at",
      "2026-12-25T04:00:00.000Z",
    ]);
  });

  it("dia sem atendimento: lista vazia, sem perguntar pelas comandas", async () => {
    mocks.respostas = { appointments: { data: [], error: null } };
    expect(await atendimentosDeHojeSemComanda("loja", "America/Sao_Paulo")).toEqual([]);
    expect(mocks.filtros.some(([tabela]) => tabela === "comandas")).toBe(false);
  });

  it.each(["appointments", "comandas"])("falha ao ler %s nunca vira 'nenhum'", async (tabela) => {
    mocks.respostas = {
      appointments: { data: [atendimento("a")], error: null },
      comandas: { data: [], error: null },
      [tabela]: { data: null, error: { message: "caiu" } },
    };
    expect(await atendimentosDeHojeSemComanda("loja", "America/Sao_Paulo")).toBeNull();
  });
});
