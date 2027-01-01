/**
 * O que o leitor de tela depende: o foco no título ao trocar de etapa, o foco no
 * resultado da reserva, os rótulos em português e nada de alerta para promoção.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { lazy, Suspense, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmationScreen } from "@/components/booking-wizard/BookingConfirmation";
import { Calendar } from "@/components/ui/calendar";
import { useFocarTituloDaEtapa } from "@/lib/focar-titulo-da-etapa";

afterEach(cleanup);

function Etapas({ etapa, aviso }: { etapa: number; aviso?: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  useFocarTituloDaEtapa(area, etapa);
  return (
    <div ref={area}>
      <h1>Primeiro</h1>
      {etapa === 2 && <h1>Segundo</h1>}
      {etapa === 2 && aviso && (
        <div tabIndex={-1} ref={(el) => el?.focus()}>
          Horário ocupado
        </div>
      )}
    </div>
  );
}

describe("foco no título da etapa", () => {
  it("não mexe no foco ao abrir a página", () => {
    render(<Etapas etapa={1} />);
    expect(document.activeElement).toBe(document.body);
  });

  it("ao trocar de etapa leva o foco ao último título", () => {
    const { rerender } = render(<Etapas etapa={1} />);
    rerender(<Etapas etapa={2} />);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Segundo" }));
  });

  it("um título anterior que continua focado não segura o foco", () => {
    const { rerender } = render(<Etapas etapa={1} />);
    const primeiro = screen.getByRole("heading", { name: "Primeiro" });
    primeiro.tabIndex = -1;
    primeiro.focus();
    rerender(<Etapas etapa={2} />);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Segundo" }));
  });

  it("não rouba o foco de um aviso que já o recebeu na etapa nova", () => {
    const { rerender } = render(<Etapas etapa={1} />);
    rerender(<Etapas etapa={2} aviso />);
    expect(document.activeElement).toHaveTextContent("Horário ocupado");
  });

  it("espera o título de uma etapa carregada sob demanda", async () => {
    let soltar!: () => void;
    const Tarde = lazy(
      () =>
        new Promise<{ default: () => React.JSX.Element }>((resolve) => {
          soltar = () => resolve({ default: () => <h1>Seus dados</h1> });
        }),
    );
    function Tela({ etapa }: { etapa: number }) {
      const area = useRef<HTMLDivElement>(null);
      useFocarTituloDaEtapa(area, etapa);
      return (
        <div ref={area}>
          {etapa === 1 ? (
            <h1>Resumo</h1>
          ) : (
            <Suspense fallback={<p>Carregando</p>}>
              <Tarde />
            </Suspense>
          )}
        </div>
      );
    }
    const { rerender } = render(<Tela etapa={1} />);
    rerender(<Tela etapa={2} />);
    await act(async () => soltar());
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Seus dados" })),
    );
  });
});

const RESERVA = {
  agendamento: { id: "a1", inicio: "2026-12-16T17:00:00Z", fim: "2026-12-16T17:30:00Z" },
  local: "Rua 1",
  fuso: "America/Sao_Paulo",
};

describe("resultado e rótulos", () => {
  it("a tela de reserva feita leva o foco ao título", () => {
    render(
      <ConfirmationScreen
        shopName="Loja"
        when="16/12 às 14:00"
        serviceName="Corte"
        profName="Ana"
        precoEmTexto="R$ 50,00"
        onNewBooking={() => {}}
        {...RESERVA}
      />,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Agendamento solicitado!" }),
    );
  });

  it("mudou o status do pagamento: o foco volta ao título novo", () => {
    const tela = (status: "PROCESSING" | "FAILED") => (
      <ConfirmationScreen
        shopName="Loja"
        when="16/12 às 14:00"
        serviceName="Corte"
        profName="Ana"
        precoEmTexto="R$ 50,00"
        paymentStatus={status}
        onNewBooking={() => {}}
        {...RESERVA}
      />
    );
    const { rerender } = render(tela("PROCESSING"));
    (document.activeElement as HTMLElement).blur();
    rerender(tela("FAILED"));
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Falha no pagamento" }),
    );
  });

  it("o calendário fala português", () => {
    render(<Calendar mode="single" month={new Date(2026, 11, 1)} />);
    expect(screen.getByRole("button", { name: "Ir para o mês anterior" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ir para o próximo mês" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Barra de navegação" })).toBeTruthy();
  });
});
