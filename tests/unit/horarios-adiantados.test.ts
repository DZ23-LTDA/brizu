import { afterEach, describe, expect, it, vi } from "vitest";
import {
  criarHorariosAdiantados,
  primeiroDiaAberto,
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
    expect(adiantados.consumir(PEDIDO)).toBeUndefined();
  });

  it.each([
    { shopId: "outra" },
    { dateISO: "2026-12-12" },
    { professionalId: "p2" },
    { serviceId: "s2" },
    { durationMinutes: 45 },
  ])("não servem a outra escolha (%o)", (outra) => {
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, async () => "ok");
    expect(adiantados.consumir({ ...PEDIDO, ...outra })).toBeUndefined();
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
    expect(adiantados.consumir(PEDIDO)).toBeUndefined();
  });

  it("falha fica para quem consumir", async () => {
    const adiantados = criarHorariosAdiantados<string>();
    adiantados.adiantar(PEDIDO, () => {
      throw new Error("fora do ar");
    });
    await expect(adiantados.consumir(PEDIDO)).rejects.toThrow("fora do ar");
  });

  it("primeiro dia aberto no fuso da loja, pulando os fechados", () => {
    // sexta 11/12/2026, 23h em São Paulo (já sábado em UTC)
    const agora = new Date("2026-12-12T02:00:00Z");
    expect(primeiroDiaAberto("America/Sao_Paulo", [], agora)).toBe("2026-12-11");
    expect(primeiroDiaAberto("America/Sao_Paulo", [5, 6], agora)).toBe("2026-12-13");
    expect(primeiroDiaAberto("America/Sao_Paulo", [0, 1, 2, 3, 4, 5, 6], agora)).toBeNull();
  });
});
