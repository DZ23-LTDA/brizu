import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R66, item 1.298: Notas do mês. O que cada papel pode é do banco (tests/sql/notas-do-mes.sql); aqui, o que o servidor faz
 * com a resposta dele e o que a tela diz de cada comanda.
 */
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  limite: true,
  sessao: null as string | null,
  motor: null as string | null,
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc } }));
vi.mock("@/lib/fiscal/guarda-da-nota.server", () => ({
  sessaoRecusada: async () => m.sessao,
  motorAberto: async () => m.motor,
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: m.limite }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn() } }));

const f = await import("@/lib/fiscal/notas-do-mes.functions");
const { mesAnterior, nomeDoMes, podeMarcar, textoDoPrazo, textosDaLinha } =
  await import("@/lib/fiscal/notas-do-mes");
type Linha = import("@/lib/fiscal/notas-do-mes").LinhaDoMes;

const LOJA = "11111111-1111-4111-8111-111111111111";
const COMANDA = "22222222-2222-4222-8222-222222222222";
const chamar = (fn: unknown, data: unknown) =>
  (fn as (a: unknown) => Promise<Record<string, unknown>>)({
    data,
    context: { userId: "dona", supabase: {} },
  });
const PEDIDO = { shopId: LOJA, mes: null, grupo: null, antes: null };
const ver = (p: Record<string, unknown> = {}) => chamar(f.verNotasDoMes, { ...PEDIDO, ...p });

const DO_BANCO = {
  comanda_id: COMANDA,
  fechada_em: "2026-11-10T15:00:00.123456+00:00",
  valor_centavos: 8000,
  recusa: null,
  nota_id: null,
  estado: null,
  motivo: null,
  numero: null,
  tem_xml: false,
  tem_pdf: false,
  cancelamento: null,
  dinheiro_voltou: false,
  dinheiro: null,
  canceladas: [],
  so_teste: false,
  fora: null,
};
const MES = {
  mes: "2026-11-01",
  hoje: "2026-12-03",
  dia_do_contador: 5,
  situacao: null,
  usa_emissor: false,
  grupo: "sem_nota",
  contagens: { sem_nota: 1 },
  tem_mais: false,
  linhas: [DO_BANCO],
};

beforeEach(() => {
  m.limite = true;
  m.sessao = null;
  m.motor = null;
  m.rpc.mockReset().mockResolvedValue({ data: "ok", error: null });
});

describe("ler o mês", () => {
  it("vai ao banco com a conta da sessão; grupo que não veio vale zero, e o motor desligado é dito", async () => {
    m.rpc.mockResolvedValue({ data: MES, error: null });
    const r = await ver();
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith("brizu_notas_do_mes", {
      _shop_id: LOJA,
      _quem: "dona",
      _mes: null,
      _grupo: null,
      _antes_de: null,
      _antes_id: null,
    });
    expect(r).toMatchObject({ ok: true, aberto: false, contagens: { sem_nota: 1, atencao: 0 } });
  });

  it("a página seguinte leva o instante inteiro da última linha: sem os microssegundos, uma comanda sumiria", async () => {
    m.rpc.mockResolvedValue({ data: MES, error: null });
    await ver({ antes: { fechadaEm: DO_BANCO.fechada_em, comandaId: COMANDA } });
    expect(m.rpc.mock.calls[0]![1]).toMatchObject({
      _antes_de: "2026-11-10T15:00:00.123456+00:00",
      _antes_id: COMANDA,
    });
  });

  it("recusa que a tela não conhece não vira 'pode pedir'", async () => {
    m.rpc.mockResolvedValue({
      data: { ...MES, linhas: [{ ...DO_BANCO, recusa: "recusa_nova" }] },
      error: null,
    });
    const r = (await ver()) as unknown as { linhas: Linha[] };
    expect(r.linhas[0]!.recusa).toBe("nao_encontrada");
  });

  it("suporte não chega ao banco, sem permissão é dito, e erro não vira lista vazia", async () => {
    m.sessao = "suporte";
    expect(await ver()).toEqual({ ok: false, porque: "suporte" });
    expect(m.rpc).not.toHaveBeenCalled();
    m.sessao = null;
    m.rpc.mockResolvedValue({ data: null, error: null });
    expect(await ver()).toEqual({ ok: false, porque: "sem_permissao" });
    m.rpc.mockResolvedValue({ data: null, error: { code: "57014" } });
    await expect(ver()).rejects.toThrow("Não foi possível concluir");
  });

  it("mês torto, grupo inventado e cursor pela metade não passam", async () => {
    for (const torto of [
      { mes: "2026-11-15" },
      { mes: "2026-13-01" },
      { grupo: "sem_valor" },
      { antes: { fechadaEm: "ontem", comandaId: COMANDA } },
    ])
      await expect(ver(torto)).rejects.toThrow();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("marcar, desfazer e o dia do contador", () => {
  const marcar = (p: Record<string, unknown> = {}) =>
    chamar(f.resolverForaDoBrizu, {
      shopId: LOJA,
      comandaId: COMANDA,
      como: "direto_no_emissor",
      numero: "12",
      ...p,
    });

  it("a recusa do banco chega à tela, e a que ela não conhece não vira sucesso", async () => {
    expect(await marcar()).toEqual({ ok: true });
    m.rpc.mockResolvedValue({ data: "nota_no_emissor", error: null });
    expect(await marcar()).toEqual({ ok: false, porque: "nota_no_emissor" });
    m.rpc.mockResolvedValue({ data: "novidade", error: null });
    expect(await marcar()).toEqual({ ok: false, porque: "nao_encontrada" });
  });

  it("número com letra, número em 'dispensou' e jeito inventado não passam", async () => {
    await expect(marcar({ numero: "12a" })).rejects.toThrow();
    await expect(marcar({ como: "contador_dispensou" })).rejects.toThrow();
    await expect(marcar({ como: "outro" })).rejects.toThrow();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("suporte e excesso de pedidos param antes do banco, nas três ações", async () => {
    const acoes = [
      () => marcar(),
      () => chamar(f.desfazerResolvidaFora, { shopId: LOJA, id: COMANDA }),
      () => chamar(f.gravarDiaDoContador, { shopId: LOJA, dia: 5 }),
    ];
    m.sessao = "suporte";
    for (const a of acoes) expect(await a()).toEqual({ ok: false, porque: "suporte" });
    m.sessao = null;
    m.limite = false;
    for (const a of acoes) expect(await a()).toEqual({ ok: false, porque: "muitas_tentativas" });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("o dia vai de 1 a 28, nulo tira, e quem não pode é avisado", async () => {
    const gravar = (dia: unknown) => chamar(f.gravarDiaDoContador, { shopId: LOJA, dia });
    for (const dia of [0, 29, 1.5]) await expect(gravar(dia)).rejects.toThrow();
    m.rpc.mockResolvedValue({ data: true, error: null });
    expect(await gravar(null)).toEqual({ ok: true });
    m.rpc.mockResolvedValue({ data: false, error: null });
    expect(await gravar(5)).toEqual({ ok: false, porque: "sem_permissao" });
  });
});

const LINHA: Linha = {
  comandaId: COMANDA,
  fechadaEm: "2026-11-10T15:00:00Z",
  valorCentavos: 8000,
  recusa: null,
  notaId: null,
  estado: null,
  motivo: null,
  numero: null,
  temXml: false,
  temPdf: false,
  cancelamento: null,
  dinheiroVoltou: false,
  dinheiro: null,
  canceladas: [],
  soTeste: false,
  fora: null,
};
const textos = (l: Partial<Linha>, podeEnviar = true) =>
  textosDaLinha({ ...LINHA, ...l }, podeEnviar).join(" ");

describe("o que a tela diz", () => {
  it("motor desligado: não manda pedir nota nem fala em configurar", () => {
    expect(textos({ recusa: "falta_configurar" }, false)).toBe("");
    expect(textos({ recusa: null }, false)).toBe("");
    expect(textos({})).toBe("Abra a comanda e peça a nota.");
  });

  it("devolução parcial diz quanto voltou e quanto ficou, mesmo com o motor desligado; a total, outra coisa", () => {
    const parcial = { dinheiroVoltou: true, dinheiro: { pago: 8000, voltou: 3000 } };
    for (const aberto of [true, false]) {
      const t = textos({ ...parcial, recusa: "falta_configurar" }, aberto).replace(/\s/g, " ");
      expect(t).toMatch(/Voltaram R\$ 30,00 dos R\$ 80,00, e ficaram R\$ 50,00/);
      expect(t).toMatch(/Pergunte ao contador/);
      expect(t).not.toMatch(/peça a nota/);
    }
    expect(textos({ dinheiroVoltou: true, dinheiro: { pago: 8000, voltou: 8000 } })).toMatch(
      /^Todo o dinheiro voltou/,
    );
    expect(textos({ dinheiroVoltou: true })).toMatch(/^Houve devolução ou contestação/);
  });

  it("a emitida com dinheiro devolvido continua valendo, e a em dúvida manda não pedir outra", () => {
    expect(textos({ estado: "emitida", dinheiroVoltou: true })).toMatch(/a nota continua valendo/);
    expect(textos({ estado: "emitida" })).toBe("");
    expect(textos({ estado: "conferindo" })).toMatch(/Não peça outra nota/);
    expect(textos({ estado: "na_fila", recusa: "responda_parceiro" })).toMatch(/Falta responder/);
    expect(textos({ estado: "na_fila" })).toMatch(/Sai sozinha/);
  });

  it("a recusada diz o motivo; a marcada só diz como foi resolvida", () => {
    expect(textos({ estado: "recusada", motivo: "certificado" })).toMatch(
      /certificado digital.*peça a nota de novo/,
    );
    const fora = { id: "f", como: "direto_no_emissor" as const, numero: "9", em: "", por: null };
    expect(textos({ estado: "recusada", motivo: "comanda_mudou", fora })).toBe(
      "A nota saiu direto no emissor, nº 9.",
    );
  });

  it("não deixa marcar o que o emissor pode ter", () => {
    const pode = (estado: Linha["estado"]) => podeMarcar({ ...LINHA, estado });
    expect(
      [null, "recusada", "cancelada", "falta_configurar", "emissor_fora"].every((e) =>
        pode(e as never),
      ),
    ).toBe(true);
    expect(["enviando", "conferindo", "emitida"].some((e) => pode(e as never))).toBe(false);
  });

  it("o prazo é o dia informado, no mês seguinte", () => {
    const em = (hoje: string, pendentes = 4, mes = "2026-12-01") =>
      textoDoPrazo({ mes, hoje }, 5, pendentes);
    expect(em("2026-12-20")).toBe(
      "O contador quer as notas até 05/01/2027. Há 4 comandas pendentes.",
    );
    expect(em("2027-01-02", 1)).toBe(
      "Faltam 3 dias para o dia combinado, 05/01/2027. Há 1 comanda pendente.",
    );
    expect(em("2027-01-04")).toMatch(/até amanhã/);
    expect(em("2027-01-05")).toMatch(/até hoje/);
    expect(em("2027-01-06")).toMatch(/^Passou do dia combinado/);
    expect(em("2027-01-06", 0)).toMatch(/^Nada pendente/);
  });

  it("os meses viram o ano", () => {
    expect(mesAnterior("2027-01-01")).toBe("2026-12-01");
    expect(nomeDoMes("2026-12-01")).toBe("dezembro de 2026");
  });
});
