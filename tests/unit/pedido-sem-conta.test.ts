/** Pedido de quem não tem conta, pela página /lgpd: a mesma resposta, no mesmo tempo, com ou sem cadastro. */
import { aniversarioPossivel, ultimoAniversario } from "@/lib/lgpd/datas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  codigo: { ok: true } as { ok: boolean; motivo?: string },
  envio: { ok: true } as { ok: boolean; motivo?: string },
  conferidos: [] as unknown[][],
  rpcs: [] as unknown[][],
  demora: 0,
  demoraDoCodigo: 0,
  erro: null as null | { code: string; message: string },
  logs: [] as unknown[][],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (v: (d: unknown) => unknown) => ({
      handler: (h: (a: { data: unknown }) => unknown) => async (a: { data: unknown }) =>
        h({ data: v(a.data) }),
    }),
  }),
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: (...a: unknown[]) => m.logs.push(a), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/conta/codigo-de-exclusao.server", () => ({
  enviarCodigo: async (...a: unknown[]) => (m.conferidos.push(a), m.envio),
  conferirCodigo: async (...a: unknown[]) => {
    m.conferidos.push(a);
    await new Promise((ok) => setTimeout(ok, m.demoraDoCodigo));
    return m.codigo;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (...a: unknown[]) => {
      m.rpcs.push(a);
      await new Promise((ok) => setTimeout(ok, m.demora));
      return { data: null, error: m.erro };
    },
  },
}));

const { enviarCodigoDeExclusao, pedirExclusaoPeloTelefone } =
  await import("@/lib/lgpd/pedido-sem-conta.functions");
const pedido = {
  slug: "salao-da-ana",
  phone: "(11) 97777-0001",
  code: "123456",
  pedido: { tipo: "exclusao_na_loja" as const },
};

/** Quanto tempo a resposta levou, no relógio de mentira. */
async function cronometrar(p: Promise<unknown>) {
  const inicio = Date.now();
  let fim = 0;
  const r = p.then((v) => ((fim = Date.now()), v));
  await vi.advanceTimersByTimeAsync(10_000);
  return { resposta: await r, ms: fim - inicio };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  m.codigo = { ok: true };
  m.envio = { ok: true };
  m.conferidos = [];
  m.rpcs = [];
  m.demora = 0;
  m.demoraDoCodigo = 0;
  m.erro = null;
  m.logs = [];
});
afterEach(() => vi.useRealTimers());

describe("confirmar o pedido", () => {
  it("a resposta e o tempo são iguais, demore o banco pouco ou muito", async () => {
    m.demora = 5; // sem ficha
    const sem = await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }));
    m.demora = 240; // com ficha
    const com = await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }));
    expect(sem).toEqual({ resposta: { ok: true }, ms: 2000 });
    expect(com).toEqual(sem);
    // conferir o código devagar não empurra a gravação para o múltiplo seguinte
    m.demoraDoCodigo = 1900;
    m.demora = 5;
    const semLento = await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }));
    m.demora = 240;
    expect(await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }))).toEqual(semLento);
  });

  it("só chega ao banco com o código certo, no formato do envio", async () => {
    m.codigo = { ok: false, motivo: "invalido" };
    expect((await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }))).resposta).toEqual({
      ok: false,
      motivo: "codigo",
    });
    expect(m.rpcs).toEqual([]);
    m.codigo = { ok: true };
    await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }));
    expect(m.conferidos.at(-1)?.slice(0, 2)).toEqual(["5511977770001", "123456"]);
    expect(m.rpcs).toEqual([
      [
        "lgpd_pedir_pelo_telefone",
        {
          _slug: "salao-da-ana",
          _fone: "5511977770001",
          _tipo: "exclusao_na_loja",
          _campos: undefined,
        },
      ],
    ]);
  });

  it("correção leva o que está errado; sem campo, ou apagar com campo, nem confere o código", async () => {
    const correcao = { tipo: "correcao" as const, campos: ["nome" as const] };
    await cronometrar(pedirExclusaoPeloTelefone({ data: { ...pedido, pedido: correcao } }));
    expect(m.rpcs.at(-1)?.[1]).toMatchObject({ _tipo: "correcao", _campos: ["nome"] });
    m.conferidos = [];
    for (const errado of [
      { tipo: "correcao", campos: [] },
      { tipo: "correcao", campos: ["cpf"] },
      { tipo: "correcao" },
      { tipo: "copia" },
      { tipo: "exclusao_na_loja", campos: ["nome"] },
    ])
      await expect(
        pedirExclusaoPeloTelefone({ data: { ...pedido, pedido: errado } as never }),
      ).rejects.toThrow();
    expect(m.conferidos).toEqual([]);
  });

  it("como deve ficar é anotado depois do pedido; o número novo só com o código dele", async () => {
    const data = {
      ...pedido,
      pedido: { tipo: "correcao" as const, campos: ["nome" as const, "telefone" as const] },
      comoFicar: { nome: "Ana Lima", telefone: "(11) 96666-0002", codigoDoTelefone: "654321" },
    };
    expect((await cronometrar(pedirExclusaoPeloTelefone({ data }))).resposta).toEqual({ ok: true });
    // o número novo é conferido antes do código do cadastro
    expect(m.conferidos.map((c) => c.slice(0, 2))).toEqual([
      ["5511966660002", "654321"],
      ["5511977770001", "123456"],
    ]);
    expect(m.rpcs.at(-1)).toEqual([
      "lgpd_anotar_valores_do_pedido",
      {
        _slug: "salao-da-ana",
        _fone: "5511977770001",
        _valores: { nome: "Ana Lima", telefone: "5511966660002" },
      },
    ]);
    m.rpcs = [];
    m.codigo = { ok: false, motivo: "invalido" };
    expect((await cronometrar(pedirExclusaoPeloTelefone({ data }))).resposta).toEqual({
      ok: false,
      motivo: "codigo_novo",
    });
    expect(m.rpcs).toEqual([]);
    await expect(
      pedirExclusaoPeloTelefone({
        data: { ...data, comoFicar: { telefone: "(11) 96666-0002" } } as never,
      }),
    ).rejects.toThrow();
  });

  it.each([
    ["limite", "limite"],
    ["vencido", "codigo"],
    ["excedido", "codigo"],
  ])("%s vira %s", async (motivo, esperado) => {
    m.codigo = { ok: false, motivo };
    expect((await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }))).resposta).toEqual({
      ok: false,
      motivo: esperado,
    });
  });

  it("falha do banco: diz que falhou, e o registro não leva número nem estabelecimento", async () => {
    m.erro = { code: "55P03", message: "5511977770001 salao-da-ana" };
    const r = await cronometrar(pedirExclusaoPeloTelefone({ data: pedido }));
    expect(r).toEqual({ resposta: { ok: false, motivo: "falha" }, ms: 2000 });
    expect(JSON.stringify(m.logs)).toContain("55P03");
    expect(JSON.stringify(m.logs)).not.toMatch(/97777|salao/);
  });
});

describe("enviar o código", () => {
  const enviar = (phone: string) => enviarCodigoDeExclusao({ data: { phone } });

  it("não recebe o estabelecimento e recusa número fora do padrão sem enviar", async () => {
    expect(await enviar("+7 999 123 4567")).toEqual({ ok: false, motivo: "telefone" });
    expect(m.conferidos).toEqual([]);
    await expect(
      enviarCodigoDeExclusao({ data: { phone: "11977770001", slug: "x" } as never }),
    ).rejects.toThrow();
  });

  it.each([
    ["limite", "limite"],
    ["robo", "robo"],
    ["robo_indisponivel", "falha"],
    ["servico", "falha"],
    ["envio", "falha"],
  ])("%s vira %s", async (motivo, esperado) => {
    m.envio = { ok: false, motivo };
    expect(await enviar("11977770001")).toEqual({ ok: false, motivo: esperado });
  });
});

it("aniversário fora da faixa que o banco aceita é recusado antes de criar o pedido", () => {
  expect(aniversarioPossivel("1899-12-31")).toBe(false);
  expect(aniversarioPossivel("1900-01-01")).toBe(true);
  expect(aniversarioPossivel(ultimoAniversario())).toBe(true);
  expect(aniversarioPossivel("2999-01-01")).toBe(false);
});
