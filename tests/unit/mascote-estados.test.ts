import { describe, expect, it } from "vitest";

import { POSES_COM_CLIPE, proximaPose, type EventoDaMascote } from "@/lib/ui/mascote-estados";

const QUE_ACENAM: EventoDaMascote[] = ["apareceu", "voltou", "chegou"];

describe("poses da mascote", () => {
  it.each(QUE_ACENAM)("parada, com '%s', acena", (evento) => {
    expect(proximaPose("parada", evento)).toBe("acenando");
  });

  it.each(QUE_ACENAM)("um clipe em andamento não é cortado nem recomeçado por '%s'", (evento) => {
    for (const pose of POSES_COM_CLIPE) expect(proximaPose(pose, evento)).toBe(pose);
  });

  it("'terminou' devolve para a imagem parada, de qualquer pose", () => {
    for (const pose of ["parada", ...POSES_COM_CLIPE] as const) {
      expect(proximaPose(pose, "terminou")).toBe("parada");
    }
  });
});
