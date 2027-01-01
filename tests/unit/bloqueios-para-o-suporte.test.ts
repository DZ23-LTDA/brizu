/**
 * Item 1.306: a tabela dos bloqueios não chega à sessão de suporte. As duas funções do servidor que ele usa leem por
 * brizu_bloqueios_para_o_suporte, e a equipe segue lendo a tabela (20261124003578).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler: (h: unknown) => h,
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/agenda/expediente/feriados.server", () => ({
  buscarFeriados: async () => [
    { data: "2026-12-25", nome: "Natal" },
    { data: "2026-12-26", nome: "Outro" },
  ],
}));

type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const listar = (await import("@/lib/agenda-v2.functions")).listScheduleBlocks as unknown as Fn;
const feriados = (await import("@/lib/agenda/expediente/feriados.functions"))
  .listarFeriadosDaLoja as unknown as Fn;

const LOJA = "00000000-0000-4000-8000-000000000001";
const FUNCAO = "brizu_bloqueios_para_o_suporte";
const pedidos: string[] = [];
let respostas: Record<string, unknown> = {};
let falha: Record<string, unknown> = {};

function consulta(nome: string) {
  const c: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: respostas[nome] ?? [], error: falha[nome] ?? null, count: 0 }).then(
        ok,
      ),
    maybeSingle: async () => ({ data: respostas[nome] ?? null, error: null }),
  };
  for (const p of ["select", "eq", "is", "in", "not", "gte", "lt", "order", "range"])
    c[p] = () => c;
  return c;
}
const context = (emSuporte: boolean) => ({
  userId: "pessoa",
  emSuporte,
  supabase: {
    from: (t: string) => (pedidos.push(t), consulta(t)),
    rpc: (f: string) => (pedidos.push(f), consulta(f)),
  },
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-24T15:00:00Z"), toFake: ["Date"] });
  pedidos.length = 0;
  falha = {};
  respostas = {
    is_shop_staff: true,
    is_shop_manager: true,
    shops: { timezone: "America/Sao_Paulo" },
  };
  respostas["brizu_feriados_nacionais"] = ["2026-12-25"];
});

describe("lista de bloqueios da agenda", () => {
  const periodo = { starts_at: "2027-01-04T15:00:00Z", ends_at: "2027-01-04T16:00:00Z" };

  it("o suporte recebe o período, sem o texto, e a tabela não é pedida", async () => {
    respostas[FUNCAO] = [
      {
        id: "b1",
        professional_id: "p1",
        profissional: "Bia",
        ...periodo,
        serie_id: "s1",
        dia_da_semana: 1,
        inicio: "12:00:00",
        fim: "13:00:00",
        vale_ate: null,
        feriado: null,
      },
      {
        id: "b2",
        professional_id: null,
        profissional: null,
        ...periodo,
        serie_id: null,
        dia_da_semana: null,
        inicio: null,
        fim: null,
        vale_ate: null,
        feriado: "2026-12-25",
      },
    ];
    await expect(listar({ data: { shopId: LOJA }, context: context(true) })).resolves.toEqual([
      {
        id: "b2",
        professional_id: null,
        ...periodo,
        title: "Motivo oculto para o suporte",
        reason: null,
        serie_id: null,
        pelo_profissional: false,
        professional: null,
        serie: null,
      },
      {
        id: "b1",
        professional_id: "p1",
        ...periodo,
        title: "Motivo oculto para o suporte",
        reason: null,
        serie_id: "s1",
        pelo_profissional: false,
        professional: { name: "Bia" },
        serie: {
          dia_da_semana: 1,
          inicio: "12:00:00",
          fim: "13:00:00",
          vale_ate: null,
          encerrada_em: null,
        },
      },
    ]);
    expect(pedidos).toEqual([FUNCAO]);
  });

  it("a falha da função aparece como erro, não como agenda livre", async () => {
    falha[FUNCAO] = new Error("fora do ar");
    await expect(listar({ data: { shopId: LOJA }, context: context(true) })).rejects.toThrow();
  });

  it("a equipe segue lendo a tabela, com o texto", async () => {
    const linha = { id: "b1", ...periodo, title: "Férias", reason: "praia" };
    respostas["barber_schedule_blocks"] = [linha];
    await expect(listar({ data: { shopId: LOJA }, context: context(false) })).resolves.toEqual([
      linha,
    ]);
    expect(pedidos).toEqual(["barber_schedule_blocks"]);
  });
});

describe("feriados do estabelecimento", () => {
  const fechados = async (emSuporte: boolean) => {
    const r = (await feriados({
      data: { shopId: LOJA, ano: 2026 },
      context: context(emSuporte),
    })) as {
      feriados: { data: string; fechado: boolean }[];
    };
    return r.feriados.filter((f) => f.fechado).map((f) => f.data);
  };

  it("o suporte vê o fechado pela data oficial que a função devolve", async () => {
    respostas[FUNCAO] = [{ feriado: "2026-12-25" }];
    await expect(fechados(true)).resolves.toEqual(["2026-12-25"]);
    expect(pedidos).not.toContain("barber_schedule_blocks");
  });

  it("a equipe vê o fechado pela marca na tabela", async () => {
    respostas["barber_schedule_blocks"] = [{ reason: "feriado_nacional:2026-12-25" }];
    await expect(fechados(false)).resolves.toEqual(["2026-12-25"]);
    expect(pedidos).not.toContain(FUNCAO);
  });

  it("a falha da função não vira feriado aberto", async () => {
    falha[FUNCAO] = new Error("fora do ar");
    await expect(fechados(true)).rejects.toThrow("Não foi possível ler os bloqueios da agenda.");
  });
});
