import { afterEach, describe, expect, it, vi } from "vitest";
import {
  criarHorariosAdiantados,
  MAXIMO_DE_PEDIDOS_ADIANTADOS,
  pedidosAdiantados,
  primeirosDiasAbertos,
  VALIDADE_DOS_HORARIOS_MS,
} from "@/components/booking-wizard/horarios-adiantados";

const PEDIDO = {
  shopId: "loja",
  dateISO: "2026-12-11",
  professionalId: "p1",
  serviceId: "s1",
  durationMinutes: 30,
};

describe("horários pedidos antes do toque na data", () => {
  afterEach(() => vi.restoreAllMocks());

  it("servem uma vez, ao mesmo pedido", async () => {
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, async () => "ok");
    await expect(adiantados.consumir(PEDIDO)).resolves.toBe("ok");
    await expect(adiantados.consumir(PEDIDO)).resolves.toBeNull();
  });

  it.each([
    { shopId: "outra" },
    { dateISO: "2026-12-12" },
    { professionalId: "p2" },
    { serviceId: "s2" },
    { durationMinutes: 45 },
  ])("não servem a outra escolha (%o)", async (outra) => {
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, async () => "ok");
    await expect(adiantados.consumir({ ...PEDIDO, ...outra })).resolves.toBeNull();
  });

  it("vencem, e o pedido repetido não consulta duas vezes", async () => {
    const relogio = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const buscar = vi.fn(async () => "ok");
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, buscar);
    adiantados.adiantar(PEDIDO, buscar);
    await Promise.resolve();
    expect(buscar).toHaveBeenCalledTimes(1);
    relogio.mockReturnValue(1_000 + VALIDADE_DOS_HORARIOS_MS + 1);
    await expect(adiantados.consumir(PEDIDO)).resolves.toBeNull();
  });

  it("pedido que falhou: nada a usar (quem consome consulta)", async () => {
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, () => {
      throw new Error("fora do ar");
    });
    await expect(adiantados.consumir(PEDIDO)).resolves.toBeNull();
  });

  it("pedido ainda em voo depois do prazo: nada a usar, sem ficar esperando", async () => {
    vi.useFakeTimers();
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, () => new Promise<string>(() => {}));
    const espera = adiantados.consumir(PEDIDO, 3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(espera).resolves.toBeNull();
    vi.useRealTimers();
  });

  it("resposta que chega depois de vencer a validade não vale", async () => {
    const relogio = vi.spyOn(Date, "now").mockReturnValue(1_000);
    let responder: (v: string) => void = () => {};
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, () => new Promise<string>((ok) => (responder = ok)));
    await Promise.resolve();
    const espera = adiantados.consumir(PEDIDO, 60_000);
    relogio.mockReturnValue(1_000 + VALIDADE_DOS_HORARIOS_MS + 1);
    responder("tarde");
    await expect(espera).resolves.toBeNull();
  });

  it("primeiros dias abertos no fuso da loja, pulando os fechados", () => {
    // sexta 11/12/2026, 23h em São Paulo (já sábado em UTC)
    const agora = new Date("2026-12-12T02:00:00Z");
    expect(primeirosDiasAbertos("America/Sao_Paulo", [], 2, agora)).toEqual([
      "2026-12-11",
      "2026-12-12",
    ]);
    expect(primeirosDiasAbertos("America/Sao_Paulo", [5, 6], 2, agora)).toEqual([
      "2026-12-13",
      "2026-12-14",
    ]);
    expect(primeirosDiasAbertos("America/Sao_Paulo", [0, 1, 2, 3, 4, 5, 6], 2, agora)).toEqual([]);
  });
});

describe("o que adiantar em cada tela (fatia 4)", () => {
  // sexta 11/12/2026, 10h em São Paulo
  const agora = new Date("2026-12-11T13:00:00Z");
  const service = { id: "s1", shop_id: "loja", duration_minutes: 30 };
  const equipe = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}` }));
  const base = {
    service,
    professional: null,
    fuso: "America/Sao_Paulo",
    diasFechados: [] as number[],
    agora,
  };
  const resumo = (pedidos: ReturnType<typeof pedidosAdiantados>) =>
    pedidos.map((p) => `${p.dateISO}/${p.professionalId}`);

  it("tela do profissional: o primeiro dia de cada profissional do serviço", () => {
    const pedidos = pedidosAdiantados({ ...base, tela: "profissional", professionals: equipe(3) });
    expect(resumo(pedidos)).toEqual(["2026-12-11/p1", "2026-12-11/p2", "2026-12-11/p3"]);
    expect(pedidos[0]).toEqual({
      shopId: "loja",
      dateISO: "2026-12-11",
      professionalId: "p1",
      serviceId: "s1",
      durationMinutes: 30,
    });
  });

  it("tela do profissional: só o primeiro dia, mesmo com folga no limite", () => {
    const pedidos = pedidosAdiantados({ ...base, tela: "profissional", professionals: equipe(1) });
    expect(resumo(pedidos)).toEqual(["2026-12-11/p1"]);
  });

  it("tela do profissional: equipe acima do limite não adianta nada", () => {
    const n = MAXIMO_DE_PEDIDOS_ADIANTADOS;
    expect(
      pedidosAdiantados({ ...base, tela: "profissional", professionals: equipe(n) }),
    ).toHaveLength(n);
    expect(
      pedidosAdiantados({ ...base, tela: "profissional", professionals: equipe(n + 1) }),
    ).toEqual([]);
  });

  it("tela do profissional: escolha anterior não restringe (a pessoa pode trocar)", () => {
    const pedidos = pedidosAdiantados({
      ...base,
      tela: "profissional",
      professional: { id: "p2" },
      professionals: equipe(2),
    });
    expect(resumo(pedidos)).toEqual(["2026-12-11/p1", "2026-12-11/p2"]);
  });

  it("tela da data: dois dias de quem foi escolhido", () => {
    const pedidos = pedidosAdiantados({
      ...base,
      tela: "data",
      professional: { id: "p2" },
      professionals: equipe(3),
    });
    expect(resumo(pedidos)).toEqual(["2026-12-11/p2", "2026-12-12/p2"]);
  });

  it("tela da data sem preferência: todos, o segundo dia só se couber", () => {
    expect(resumo(pedidosAdiantados({ ...base, tela: "data", professionals: equipe(3) }))).toEqual([
      "2026-12-11/p1",
      "2026-12-11/p2",
      "2026-12-11/p3",
      "2026-12-12/p1",
      "2026-12-12/p2",
      "2026-12-12/p3",
    ]);
    expect(pedidosAdiantados({ ...base, tela: "data", professionals: equipe(4) })).toHaveLength(4);
  });

  it("dias fechados são pulados e sem profissional nada é pedido", () => {
    const pedidos = pedidosAdiantados({
      ...base,
      tela: "profissional",
      professionals: equipe(1),
      diasFechados: [5, 6],
    });
    expect(resumo(pedidos)).toEqual(["2026-12-13/p1"]);
    expect(pedidosAdiantados({ ...base, tela: "profissional", professionals: [] })).toEqual([]);
  });
});
