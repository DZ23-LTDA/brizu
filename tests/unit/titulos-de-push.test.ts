import { describe, expect, it } from "vitest";

import {
  corpoDoPush,
  TITULO_DO_PUSH_DA_EQUIPE,
  TITULO_DO_PUSH_DO_CLIENTE,
  TITULO_DO_PUSH_PADRAO,
} from "@/lib/infra/titulos-de-push";

describe("notificações push lidas em voz alta", () => {
  const titulos = [
    ...Object.values(TITULO_DO_PUSH_DA_EQUIPE),
    ...Object.values(TITULO_DO_PUSH_DO_CLIENTE),
    TITULO_DO_PUSH_PADRAO,
  ];

  it.each(titulos)("título '%s': só palavras, sem desenho nem marcação", (titulo) => {
    expect(titulo).toMatch(/^\p{Lu}[\p{L} ]+$/u);
    expect(titulo).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(titulo.length).toBeLessThanOrEqual(40);
  });

  it("os avisos da equipe dizem coisas diferentes", () => {
    const daEquipe = Object.values(TITULO_DO_PUSH_DA_EQUIPE);
    expect(new Set(daEquipe).size).toBe(daEquipe.length);
  });

  it("o corpo separa por vírgula e pula o que falta", () => {
    expect(corpoDoPush(["Ana", "Corte", "10/12 às 14:30"])).toBe("Ana, Corte, 10/12 às 14:30");
    expect(corpoDoPush([null, "Corte", undefined, "  "])).toBe("Corte");
    expect(corpoDoPush([])).toBe("");
  });
});
