import { describe, expect, it } from "vitest";
import {
  avisoDeMudancaDaPrevia,
  rotuloDaPrevia,
  tipoDaFalhaDaPrevia,
} from "@/lib/financeiro/previa-do-caixa";

// 17:05 UTC = 14:05 no relógio da loja (America/Sao_Paulo), qualquer que seja o fuso do processo
const AS_14_05 = new Date("2026-12-24T17:05:00Z");
const semNbsp = (t: string) => t.replace(/\u00a0/g, " ");

describe("prévia do caixa: hora da conta", () => {
  it("valor e hora numa frase só, no relógio da loja", () => {
    expect(semNbsp(rotuloDaPrevia(17000, AS_14_05, "America/Sao_Paulo"))).toBe(
      "Esperado em caixa: R$ 170,00, consultado às 14:05",
    );
  });
  it("aviso de mudança diz o valor e a hora de antes", () => {
    expect(semNbsp(avisoDeMudancaDaPrevia(17000, AS_14_05, "America/Sao_Paulo"))).toBe(
      "O esperado mudou: era R$ 170,00 às 14:05. Confira a diferença de novo.",
    );
  });
});

describe("prévia do caixa: por que não veio", () => {
  it.each([
    // 42501 sem o marcador da função (ex.: sessão vencida) segue recuperável
    [{ code: "42501", message: "authentication_required" }, true, "falhou"],
    [{ code: "42501", message: "cash_session_preview_forbidden" }, true, "sem_permissao"],
    [{ message: "cash_session_preview_forbidden" }, true, "sem_permissao"],
    // sem rede, nada do servidor é de agora
    [{ message: "cash_session_preview_forbidden" }, false, "offline"],
    [new TypeError("Failed to fetch"), true, "offline"],
    [{ message: "TypeError: NetworkError when attempting to fetch resource." }, true, "offline"],
    [{ message: "boom" }, false, "offline"],
    [{ message: "boom" }, true, "falhou"],
    ["Failed to fetch", true, "offline"],
    [{ message: "permission denied (proxy)" }, true, "falhou"],
    [null, true, "falhou"],
  ])("%o (online %s) -> %s", (erro, online, esperado) => {
    expect(tipoDaFalhaDaPrevia(erro, online)).toBe(esperado);
  });
});
