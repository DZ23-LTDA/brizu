import { describe, expect, it } from "vitest";
import { textoDaReserva } from "@/lib/financeiro/reserva-do-pagamento";

/*
 * G6, item 8: antes de pagar o sinal, o cliente vê até quando o horário fica
 * reservado, com o horário REAL da reserva (payment_hold_until), nunca um
 * número fixo inventado.
 */
const AGORA = Date.parse("2026-12-09T13:00:00Z");
const GENERICO = "Conclua o pagamento para garantir o agendamento.";

describe("textoDaReserva", () => {
  it("mostra a hora da reserva (no fuso pedido) e quanto falta", () => {
    expect(textoDaReserva("2026-12-09T13:33:00Z", AGORA, "America/Sao_Paulo")).toBe(
      "Seu horário fica reservado até 10:33 (faltam 33 minutos). Conclua o pagamento até lá; depois disso ele volta a ficar livre para outras pessoas.",
    );
  });

  it("arredonda para cima e usa o singular no último minuto", () => {
    expect(textoDaReserva("2026-12-09T13:00:20Z", AGORA, "America/Sao_Paulo")).toContain(
      "(falta 1 minuto)",
    );
    expect(textoDaReserva("2026-12-09T13:01:30Z", AGORA, "America/Sao_Paulo")).toContain(
      "(faltam 2 minutos)",
    );
  });

  it("sem reserva ou valor inválido: texto genérico, sem prazo", () => {
    expect(textoDaReserva(null, AGORA, "America/Sao_Paulo")).toBe(GENERICO);
    expect(textoDaReserva("não é data", AGORA, "America/Sao_Paulo")).toBe(GENERICO);
  });

  it("prazo conhecido que já passou: diz que a reserva acabou, sem prometer nada", () => {
    for (const ate of ["2026-12-09T12:59:00Z", "2026-12-09T13:00:00Z"]) {
      const texto = textoDaReserva(ate, AGORA, "America/Sao_Paulo");
      expect(texto).toMatch(
        /^O prazo da reserva deste horário acabou e ele pode já ter sido ocupado\./,
      );
      expect(texto).not.toMatch(/fica reservado/);
    }
  });
});
