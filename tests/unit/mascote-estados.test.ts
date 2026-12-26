import { describe, expect, it } from "vitest";

import {
  POSES_COM_CLIPE,
  proximaPose,
  type EventoDaMascote,
  type Pose,
} from "@/lib/ui/mascote-estados";

const QUE_ACENAM: EventoDaMascote[] = ["apareceu", "voltou", "chegou"];
const TODAS: Pose[] = ["parada", ...POSES_COM_CLIPE];

describe("poses da mascote", () => {
  it.each(QUE_ACENAM)("parada, com '%s', acena", (evento) => {
    expect(proximaPose("parada", evento)).toBe("acenando");
  });

  it.each(QUE_ACENAM)("um clipe em andamento não é cortado nem recomeçado por '%s'", (evento) => {
    for (const pose of POSES_COM_CLIPE) expect(proximaPose(pose, evento)).toBe(pose);
  });

  it("abrir o cartão faz a mascote falar, de qualquer pose", () => {
    for (const pose of TODAS) expect(proximaPose(pose, "abriu")).toBe("falando");
  });

  it("chegar ao link do WhatsApp faz a mascote apontar, de qualquer pose", () => {
    for (const pose of TODAS) expect(proximaPose(pose, "indicou")).toBe("apontando");
  });

  it("'terminou' devolve para a imagem parada, de qualquer pose", () => {
    for (const pose of TODAS) expect(proximaPose(pose, "terminou")).toBe("parada");
  });
});
