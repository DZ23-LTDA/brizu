import { describe, expect, it } from "vitest";

import { dataCurta } from "@/lib/clientes/data-curta";
import { campoParaInstante, instanteParaCampo } from "@/lib/loja/data-e-hora-do-campo";

describe("campo de data e hora no relógio da loja", () => {
  it.each([
    ["America/Manaus", "2026-12-24T23:30"],
    ["America/Sao_Paulo", "2026-12-25T00:30"],
    ["America/Rio_Branco", "2026-12-24T22:30"],
  ])("%s: vai e volta sem deslocar", (fuso, campo) => {
    const instante = "2026-12-25T03:30:00.000Z";
    expect(instanteParaCampo(instante, fuso)).toBe(campo);
    expect(campoParaInstante(campo, fuso)).toBe(instante);
  });

  it("valor que não é data vira campo vazio", () => {
    expect(instanteParaCampo("lixo", "America/Manaus")).toBe("");
  });
});

describe("última visita do cliente", () => {
  it("o dia de um instante é o da loja; data pura não muda", () => {
    expect(dataCurta("2026-12-25T03:30:00Z", "America/Manaus")).toBe("24/12/2026");
    expect(dataCurta("2026-12-25T03:30:00Z", "America/Sao_Paulo")).toBe("25/12/2026");
    expect(dataCurta("2026-12-25", "America/Manaus")).toBe("25/12/2026");
    expect(dataCurta(null, "America/Manaus")).toBe("Sem visita");
    expect(dataCurta("lixo", "America/Manaus")).toBe("Sem visita");
  });
});
