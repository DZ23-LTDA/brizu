import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as matchers from "@testing-library/jest-dom/matchers";

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("sonner", () => ({ toast: toastMocks }));

import { ConfirmationScreen } from "@/components/booking-wizard/BookingConfirmation";
import { copyPixCode } from "@/lib/pix-clipboard";

expect.extend(matchers);

describe("BookingConfirmation", () => {
  beforeEach(() => {
    toastMocks.success.mockReset();
    toastMocks.error.mockReset();
  });

  it("does not claim that payment or the appointment is confirmed for pay-on-site", () => {
    render(
      <ConfirmationScreen
        shopName="Barbearia QA"
        when="22/09/2026 às 10:00"
        serviceName="Corte"
        profName="Profissional QA"
        price={75}
        paymentMethod="LOCAL"
        paymentStatus="PENDING"
        onNewBooking={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Agendamento solicitado!" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "A barbearia recebeu sua solicitação. O pagamento será feito no estabelecimento.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Agendamento confirmado!")).not.toBeInTheDocument();
  });

  it("keeps the confirmed copy for a completed payment", () => {
    render(
      <ConfirmationScreen
        shopName="Barbearia QA"
        when="22/09/2026 às 10:00"
        serviceName="Corte"
        profName="Profissional QA"
        price={75}
        paymentMethod="CARD"
        paymentStatus="PAID"
        onNewBooking={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Agendamento confirmado!" })).toBeInTheDocument();
  });

  it("confirma quando o código PIX é copiado", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    await expect(copyPixCode("pix-code")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("pix-code");
    expect(toastMocks.success).toHaveBeenCalledWith("Código PIX copiado.");
  });

  it("orienta cópia manual quando a área de transferência falha", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });

    await expect(copyPixCode("pix-code")).resolves.toBe(false);
    expect(toastMocks.error).toHaveBeenCalledWith(
      "Não foi possível copiar. Selecione o código PIX e copie manualmente.",
    );
  });
});
