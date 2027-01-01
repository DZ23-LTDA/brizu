import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// A central de verdade consulta conversas e abre canal em tempo real: aqui só
// importa se ela monta ou não, então vira um marcador.
const montou = vi.fn();
vi.mock("@/components/human-alert-center", () => ({
  HumanAlertCenter: () => {
    montou();
    return <button type="button">Humano</button>;
  },
}));

import { CentralHumanaDoCabecalho } from "@/components/admin/central-humana-do-cabecalho";

describe("CentralHumanaDoCabecalho", () => {
  it.each([undefined, null, ""])(
    "sem loja resolvida (%s) a central não monta e fica só a reserva do lugar",
    (shopId) => {
      montou.mockClear();
      render(<CentralHumanaDoCabecalho shopId={shopId} />);

      expect(montou).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Humano" })).toBeNull();
      expect(screen.getByTestId("reserva-central-humana").getAttribute("aria-hidden")).toBe("true");
    },
  );

  it("com a loja resolvida monta a central e tira a reserva", () => {
    montou.mockClear();
    render(<CentralHumanaDoCabecalho shopId="loja-1" />);

    expect(montou).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Humano" })).toBeTruthy();
    expect(screen.queryByTestId("reserva-central-humana")).toBeNull();
  });
});
