import { describe, expect, it } from "vitest";

import { mensagemDoMover } from "@/lib/agenda-acoes";
import { minutosDepoisDaTroca } from "@/lib/agenda/troca-de-valor";

describe("troca de profissional: duração", () => {
  it("vale a do novo só quando o cadastro dos dois é diferente", () => {
    expect(minutosDepoisDaTroca(60, 60, 90)).toBe(90);
    // esticado à mão, com cadastro igual: fica como a equipe deixou
    expect(minutosDepoisDaTroca(75, 60, 60)).toBe(75);
    expect(minutosDepoisDaTroca(60, 60, 0)).toBe(60);
    expect(minutosDepoisDaTroca(60, undefined, undefined)).toBe(60);
  });

  it("horário que não coube por causa da duração nova diz os minutos", () => {
    const fuso = "America/Sao_Paulo";
    expect(mensagemDoMover("HORARIO_OCUPADO", fuso, null, 90)).toContain("leva 90 minutos");
    expect(mensagemDoMover("HORARIO_OCUPADO", fuso)).toBe(
      "Horário em conflito com outro agendamento.",
    );
  });
});
