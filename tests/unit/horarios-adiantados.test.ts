import { afterEach, describe, expect, it, vi } from "vitest";
import {
  criarHorariosAdiantados,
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
