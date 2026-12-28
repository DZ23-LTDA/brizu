import { describe, expect, it } from "vitest";
import { faseDoPrazo, textoDaReserva } from "@/lib/financeiro/reserva-do-pagamento";

/*
 * G6, item 8: antes de pagar o sinal, o cliente vê até quando o horário fica
 * reservado, com o horário REAL da reserva (payment_hold_until), nunca um
 * número fixo inventado.
 */
const AGORA = Date.parse("2026-12-09T13:00:00Z");
const GENERICO = "Conclua o pagamento para garantir o agendamento.";
const FIM = "Depois disso, o horário volta a ficar livre.";

describe("textoDaReserva", () => {
  it("diz quanto falta, sem hora, arredondando para cima", () => {
    expect(textoDaReserva("2026-12-09T13:33:00Z", AGORA)).toBe(
      `Faltam 33 minutos para pagar. ${FIM}`,
    );
    expect(textoDaReserva("2026-12-09T13:00:20Z", AGORA)).toBe(`Falta 1 minuto para pagar. ${FIM}`);
    expect(textoDaReserva("2026-12-09T13:01:30Z", AGORA)).toContain("Faltam 2 minutos");
  });

  it("sem reserva ou valor inválido: texto genérico, sem prazo", () => {
    expect(textoDaReserva(null, AGORA)).toBe(GENERICO);
    expect(textoDaReserva("não é data", AGORA)).toBe(GENERICO);
  });

  it("vencido: só diz que nada foi cobrado com a confirmação do servidor", () => {
    for (const ate of ["2026-12-09T12:59:00Z", "2026-12-09T13:00:00Z"]) {
      expect(textoDaReserva(ate, AGORA)).toBe(
        "O prazo para pagar acabou. Estamos conferindo o seu pagamento.",
      );
      expect(textoDaReserva(ate, AGORA, true)).toBe(
        "O prazo para pagar acabou e o horário foi liberado. Nada foi cobrado.",
      );
    }
  });

  it("as fases viram aos 5 minutos, a 1 e no fim", () => {
    const fase = (s: number) => faseDoPrazo(new Date(AGORA + s * 1000).toISOString(), AGORA);
    expect([301, 300, 61, 60, 1, 0].map(fase)).toEqual([
      "correndo",
      "cinco",
      "cinco",
      "um",
      "um",
      "acabou",
    ]);
    expect(faseDoPrazo(null, AGORA)).toBe("sem_prazo");
  });
});
