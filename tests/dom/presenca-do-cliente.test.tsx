import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  CanceladoPeloCliente,
  PresencaDoCliente,
  RemarcadoPeloCliente,
} from "@/components/agenda/presenca-do-cliente";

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

describe("cancelado pelo cliente", () => {
  afterEach(cleanup);
  const em = "2099-01-04T13:30:00Z";

  it("mostra quando foi pelo link", () => {
    render(
      <CanceladoPeloCliente
        fuso="America/Sao_Paulo"
        status="canceled"
        motivo="cliente_link"
        em={em}
      />,
    );
    expect(screen.getByText(/Cancelado pelo cliente \(link\), 04\/01\/2099 às 10:30/)).toBeTruthy();
  });

  it("cancelado pela Sofia: diz que foi pelo WhatsApp", () => {
    render(
      <CanceladoPeloCliente
        fuso="America/Sao_Paulo"
        status="canceled"
        motivo="cliente_whatsapp"
        em={em}
      />,
    );
    expect(screen.getByText(/Cancelado pelo cliente \(WhatsApp\)/)).toBeTruthy();
  });

  it.each([
    ["cancelado pela loja", "canceled", null],
    ["ainda de pé", "confirmed", "cliente_link"],
  ])("nada quando %s", (_caso, status, motivo) => {
    const { container } = render(
      <CanceladoPeloCliente fuso="America/Sao_Paulo" status={status} motivo={motivo} em={em} />,
    );
    expect(container.textContent).toBe("");
  });
});

describe("remarcado pelo cliente na agenda", () => {
  afterEach(cleanup);
  const em = "2099-01-04T13:30:00Z";

  it("mostra quando foi pelo link", () => {
    render(<RemarcadoPeloCliente fuso="America/Sao_Paulo" status="confirmed" em={em} por={null} />);
    expect(screen.getByText(/Remarcado pelo cliente, 04\/01\/2099 às 10:30/)).toBeTruthy();
  });

  it.each([
    ["nunca remarcado", "confirmed", null, null],
    ["remarcado por alguém da casa", "confirmed", em, "u-1"],
    ["já cancelado", "canceled", em, null],
  ])("nada quando %s", (_caso, status, quando, por) => {
    const { container } = render(
      <RemarcadoPeloCliente fuso="America/Sao_Paulo" status={status} em={quando} por={por} />,
    );
    expect(container.textContent).toBe("");
  });
});
