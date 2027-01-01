import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as matchers from "@testing-library/jest-dom/matchers";

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/aviso", () => ({ toast: toastMocks }));

import { ConfirmationScreen } from "@/components/booking-wizard/BookingConfirmation";
import { copyPixCode } from "@/lib/financeiro/pix-clipboard";

expect.extend(matchers);

const loja = {
  agendamento: { id: "ag-1", inicio: "2026-09-22T13:00:00.000Z", fim: "2026-09-22T13:30:00.000Z" },
  local: "Rua das Flores, 10, Brasília, DF",
  fuso: "America/Sao_Paulo",
};
const tela = (extra: Partial<Parameters<typeof ConfirmationScreen>[0]> = {}) =>
  render(
    <ConfirmationScreen
      shopName="Barbearia QA"
      when="22/09/2026 às 10:00"
      serviceName="Corte"
      profName="Mateo"
      precoEmTexto="R$ 75,00"
      onNewBooking={vi.fn()}
      {...loja}
      {...extra}
    />,
  );

describe("BookingConfirmation", () => {
  afterEach(cleanup);

  it("oferece o arquivo de calendário e o Google Agenda com hora e endereço", () => {
    tela();
    const arquivo = screen.getByRole("link", { name: "Salvar no calendário" });
    expect(arquivo).toHaveAttribute("download", "agendamento.ics");
    const ics = decodeURIComponent(arquivo.getAttribute("href")!.split(",").slice(1).join(","));
    expect(ics).toContain("DTSTART:20260922T130000Z");
    expect(ics).toContain("DTEND:20260922T133000Z");
    expect(ics).toContain("UID:ag-1@brizu");
    const google = new URL(
      screen.getByRole("link", { name: "Google Agenda" }).getAttribute("href")!,
    );
    expect(google.searchParams.get("location")).toBe("Rua das Flores, 10, Brasília, DF");
    expect(google.searchParams.get("ctz")).toBe("America/Sao_Paulo");
    expect(google.searchParams.get("text")).toBe("Corte com Mateo — Barbearia QA");
  });

  it.each([
    ["pagamento recusado", { paymentStatus: "FAILED" as const }],
    ["pagamento processando", { paymentStatus: "PROCESSING" as const }],
    ["PIX pendente", { paymentMethod: "PIX" as const, paymentStatus: "PENDING" as const }],
    ["cartão pendente", { paymentMethod: "CARD" as const, paymentStatus: "PENDING" as const }],
  ])("sem calendário quando %s", (_caso, extra) => {
    tela(extra);
    expect(screen.queryByRole("link", { name: /calendário|Google Agenda/ })).toBeNull();
  });

  it("com o link do horário, pede para guardá-lo; sem link ou com pagamento recusado, não", () => {
    tela({ linkDoHorario: "https://exemplo.test/h/abc" });
    expect(
      screen.getByRole("link", { name: "Ver, remarcar ou cancelar meu horário" }),
    ).toHaveAttribute("href", "https://exemplo.test/h/abc");
    expect(screen.getByText(/Guarde este link/)).toBeInTheDocument();
    cleanup();
    tela({ linkDoHorario: null });
    expect(screen.queryByText(/Guarde este link/)).toBeNull();
    cleanup();
    tela({ linkDoHorario: "https://exemplo.test/h/abc", paymentStatus: "FAILED" });
    expect(screen.queryByText(/Guarde este link/)).toBeNull();
  });

  it("volta ao WhatsApp só quando há conversa para voltar", () => {
    tela({ voltarAoWhatsApp: "https://wa.me/5561999990000" });
    expect(screen.getByRole("link", { name: "Voltar ao WhatsApp" })).toHaveAttribute(
      "href",
      "https://wa.me/5561999990000",
    );
    cleanup();
    tela({ voltarAoWhatsApp: null });
    expect(screen.queryByRole("link", { name: "Voltar ao WhatsApp" })).toBeNull();
  });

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
        precoEmTexto="R$ 75,00"
        paymentMethod="LOCAL"
        paymentStatus="PENDING"
        onNewBooking={vi.fn()}
        {...loja}
      />,
    );

    expect(screen.getByRole("heading", { name: "Agendamento solicitado!" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "A empresa recebeu sua solicitação. O pagamento será feito no estabelecimento.",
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
        precoEmTexto="R$ 75,00"
        paymentMethod="CARD"
        paymentStatus="PAID"
        onNewBooking={vi.fn()}
        {...loja}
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

  it("mostra o aviso do cupom aplicado", () => {
    tela({ avisoDoCupom: { tipo: "ok", texto: "Cupom aplicado. Total com desconto: R$ 100,00." } });
    expect(screen.getByTestId("aviso-do-cupom").textContent).toMatch(/Cupom aplicado/);
  });

  it("mostra o aviso quando o cupom não entrou (horário mesmo assim confirmado)", () => {
    tela({
      avisoDoCupom: {
        tipo: "aviso",
        texto: "Seu horário está marcado, mas o desconto não entrou: Este cupom já venceu.",
      },
    });
    const aviso = screen.getByTestId("aviso-do-cupom");
    expect(aviso.textContent).toMatch(/desconto não entrou/);
    expect(aviso).toHaveAttribute("role", "status");
  });

  it("sem cupom: nenhum aviso de cupom", () => {
    tela();
    expect(screen.queryByTestId("aviso-do-cupom")).toBeNull();
  });
});
