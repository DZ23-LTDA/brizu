import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc.fn(...a) },
}));

const { formatarCnpj } = await import("@/lib/comum/cnpj");
const {
  AVISO_DO_COMPROVANTE,
  ROTULO_DO_ESTADO,
  agendamentosComComprovante,
  lerComprovante,
  lerComprovanteDoBanco,
  lerComprovantesDaResposta,
  rotuloDoMetodo,
  rotuloDoTipo,
} = await import("@/lib/cliente/comprovante");

const bom = {
  numero: "A1B2C3D4",
  pago_em: "2026-12-25T15:00:00Z",
  valor_centavos: 3000,
  tipo: "sinal",
  estornado_centavos: 0,
  estado: "pago",
  metodo: "PIX",
  moeda: "BRL",
  estabelecimento: "Estúdio Lua",
  servico: "Corte",
  horario: "2026-12-30T17:00:00Z",
};

beforeEach(() => {
  rpc.fn.mockReset();
});

describe("textos do comprovante (um lugar só)", () => {
  it("a frase aprovada é uma constante única", () => {
    expect(AVISO_DO_COMPROVANTE).toBe(
      "Este comprovante registra o pagamento feito pela internet. Não é nota fiscal.",
    );
  });
  it("rótulos em português", () => {
    expect(ROTULO_DO_ESTADO.estornado_em_parte).toBe("Estornado em parte");
    expect(rotuloDoMetodo("PIX")).toBe("Pix");
    expect(rotuloDoMetodo("CARD")).toBe("Cartão");
    expect(rotuloDoMetodo("OUTRO")).toBe("OUTRO");
    expect(rotuloDoTipo("sinal")).toBe("Sinal");
    expect(rotuloDoTipo("pagamento")).toBe("Pagamento");
  });
  it("CNPJ para exibir, numérico ou com letras; fora do formato volta igual", () => {
    expect(formatarCnpj("11222333000181")).toBe("11.222.333/0001-81");
    expect(formatarCnpj("12ABC34501DE35")).toBe("12.ABC.345/01DE-35");
    expect(formatarCnpj("123")).toBe("123");
  });
});

describe("lerComprovanteDoBanco", () => {
  it("lê a forma combinada", () => {
    expect(lerComprovanteDoBanco(bom)).toEqual({
      numero: "A1B2C3D4",
      pagoEm: "2026-12-25T15:00:00Z",
      valorCentavos: 3000,
      tipo: "sinal",
      estornadoCentavos: 0,
      emAndamentoCentavos: 0,
      estado: "pago",
      metodo: "PIX",
      estabelecimento: "Estúdio Lua",
      razaoSocial: null,
      cnpj: null,
      servico: "Corte",
      horario: "2026-12-30T17:00:00Z",
      fuso: "America/Sao_Paulo",
    });
  });
  it("razão social e CNPJ só quando vêm; vazio vira nulo", () => {
    const c = lerComprovanteDoBanco({
      ...bom,
      razao_social: "Lua Estética LTDA",
      cnpj: "11222333000181",
    });
    expect(c?.razaoSocial).toBe("Lua Estética LTDA");
    expect(c?.cnpj).toBe("11222333000181");
    const v = lerComprovanteDoBanco({ ...bom, razao_social: "", cnpj: null });
    expect(v?.razaoSocial).toBeNull();
    expect(v?.cnpj).toBeNull();
  });
  it("o fuso do estabelecimento vem do banco; sem ele, São Paulo", () => {
    expect(lerComprovanteDoBanco({ ...bom, fuso: "America/Manaus" })?.fuso).toBe("America/Manaus");
    expect(lerComprovanteDoBanco(bom)?.fuso).toBe("America/Sao_Paulo");
  });
  it("só reais: outra moeda é rejeitada", () => {
    expect(lerComprovanteDoBanco({ ...bom, moeda: "USD" })).toBeNull();
    expect(lerComprovanteDoBanco({ ...bom, moeda: undefined })).toBeNull();
  });
  it("serviço vazio vira nulo; forma inesperada vira nulo", () => {
    expect(lerComprovanteDoBanco({ ...bom, servico: "" })?.servico).toBeNull();
    for (const ruim of [
      null,
      "texto",
      {},
      { ...bom, estado: "inventado" },
      { ...bom, tipo: "x" },
      { ...bom, valor_centavos: "3000" },
      { ...bom, valor_centavos: 30.5 },
      { ...bom, numero: "" },
    ]) {
      expect(lerComprovanteDoBanco(ruim)).toBeNull();
    }
  });
});

describe("lerComprovantesDaResposta", () => {
  it("lista com mais de um, incluindo devolução em andamento", () => {
    const r = lerComprovantesDaResposta({
      comprovantes: [
        bom,
        { ...bom, estado: "devolucao_em_andamento", estorno_em_andamento_centavos: 500 },
      ],
    });
    expect(r?.map((i) => i.emAndamentoCentavos)).toEqual([0, 500]);
  });

  it("forma inesperada, lista vazia ou um item ruim derrubam tudo", () => {
    expect(lerComprovantesDaResposta(null)).toBeNull();
    expect(lerComprovantesDaResposta({ comprovantes: [] })).toBeNull();
    expect(lerComprovantesDaResposta({ comprovantes: [bom, { ...bom, moeda: "USD" }] })).toBeNull();
    expect(lerComprovantesDaResposta(bom)).toBeNull();
  });
});

describe("lerComprovante", () => {
  it("devolve o comprovante", async () => {
    rpc.fn.mockResolvedValue({ data: { comprovantes: [bom] }, error: null });
    const r = await lerComprovante("ag-1");
    expect(rpc.fn).toHaveBeenCalledWith("brizu_comprovante_do_sinal", { _appointment_id: "ag-1" });
    expect(r.ok && r.comprovantes?.[0]?.numero).toBe("A1B2C3D4");
  });
  it("sem comprovante (nulo) é diferente de falha", async () => {
    rpc.fn.mockResolvedValue({ data: null, error: null });
    expect(await lerComprovante("ag-1")).toEqual({ ok: true, comprovantes: null });
  });
  it("erro, exceção e forma inesperada são falha (tentar de novo), nunca 'sem comprovante'", async () => {
    rpc.fn.mockResolvedValue({ data: null, error: { message: "x" } });
    expect(await lerComprovante("ag-1")).toEqual({ ok: false });
    rpc.fn.mockReset().mockRejectedValue(new Error("rede"));
    expect(await lerComprovante("ag-1")).toEqual({ ok: false });
    rpc.fn.mockReset().mockResolvedValue({ data: { lixo: 1 }, error: null });
    expect(await lerComprovante("ag-1")).toEqual({ ok: false });
  });
});

describe("agendamentosComComprovante", () => {
  it("ids únicos em blocos de 100, e junta o que cada bloco devolveu", async () => {
    rpc.fn
      .mockResolvedValueOnce({ data: ["a", 7], error: null })
      .mockResolvedValueOnce({ data: ["b"], error: null });
    const ids = Array.from({ length: 130 }, (_, i) => `id-${i % 120}`);
    const r = await agendamentosComComprovante(ids);
    expect(rpc.fn).toHaveBeenCalledTimes(2);
    const enviados = rpc.fn.mock.calls.map((c) => c[1]._ids as string[]);
    expect(enviados[0]).toHaveLength(100);
    expect(enviados[1]).toHaveLength(20);
    expect(new Set(enviados.flat()).size).toBe(120);
    expect([...(r ?? [])].sort()).toEqual(["a", "b"]);
  });
  it("lista vazia não chama o banco", async () => {
    expect((await agendamentosComComprovante([]))?.size).toBe(0);
    expect(rpc.fn).not.toHaveBeenCalled();
  });
  it("falha (erro, forma inesperada, exceção, ou um bloco só) devolve null, nunca 'nenhum'", async () => {
    rpc.fn.mockResolvedValue({ data: null, error: { message: "x" } });
    expect(await agendamentosComComprovante(["a"])).toBeNull();
    rpc.fn.mockReset().mockResolvedValue({ data: "texto", error: null });
    expect(await agendamentosComComprovante(["a"])).toBeNull();
    rpc.fn.mockReset().mockRejectedValue(new Error("rede"));
    expect(await agendamentosComComprovante(["a"])).toBeNull();
    rpc.fn
      .mockReset()
      .mockResolvedValueOnce({ data: ["a"], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "x" } });
    const ids = Array.from({ length: 150 }, (_, i) => `id-${i}`);
    expect(await agendamentosComComprovante(ids)).toBeNull();
  });
});
