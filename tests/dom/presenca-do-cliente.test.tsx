import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PresencaDoCliente } from "@/components/agenda/presenca-do-cliente";

const futuro = "2099-01-05T13:00:00Z";
const base = { encerrado: false, confirmadoEm: null, lembradoEm: null, inicio: futuro };

describe("selo de presença na agenda", () => {
  afterEach(cleanup);

  it("confirmou: mostra, mesmo sem lembrete registrado", () => {
    render(<PresencaDoCliente {...base} confirmadoEm="2099-01-04T13:00:00Z" />);
    expect(screen.getByText("Cliente confirmou")).toBeTruthy();
  });

  it("lembrado e sem responder, ainda por vir: avisa", () => {
    render(<PresencaDoCliente {...base} lembradoEm="2099-01-04T13:00:00Z" />);
    expect(screen.getByText("Sem resposta ao lembrete")).toBeTruthy();
  });

  it.each([
    ["sem lembrete", base],
    ["horário já passou", { ...base, lembradoEm: "x", inicio: "2020-01-01T10:00:00Z" }],
    ["encerrado", { ...base, encerrado: true, confirmadoEm: "x", lembradoEm: "x" }],
  ])("nada quando %s", (_caso, props) => {
    const { container } = render(<PresencaDoCliente {...props} />);
    expect(container.textContent).toBe("");
  });
});
