import { describe, expect, it } from "vitest";

import {
  avisoDoIntervaloParaEquipe,
  recusaDoIntervalo,
} from "@/lib/agenda/intervalo-entre-sessoes";

describe("textos do intervalo entre sessões", () => {
  it("o cliente lê a primeira data possível", () => {
    expect(recusaDoIntervalo("intervalo_sessoes:2027-01-15")).toContain("15/01");
  });

  it("outro código, ou código sem data, não vira essa recusa", () => {
    expect(recusaDoIntervalo("slot_taken")).toBeNull();
    expect(recusaDoIntervalo("intervalo_sessoes:")).toBeNull();
  });

  it("a equipe lê a sessão que está perto e a primeira data livre", () => {
    const texto = avisoDoIntervaloParaEquipe({ sessao: "2027-01-05", primeira_data: "2027-01-15" });
    expect(texto).toContain("05/01");
    expect(texto).toContain("15/01");
  });
});
