import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmationScreen } from "@/components/booking-wizard/BookingConfirmation";

/**
 * Tela final do agendamento e promessas da jornada:
 * - o link para ver, remarcar ou cancelar (o mesmo dos lembretes) aparece quando existe;
 * - a home e a tela de pagamento não prometem o que depende da loja (confirmação na hora,
 *   WhatsApp sem condição).
 */
const base = {
  shopName: "Loja",
  when: "05/01 às 10:00",
  serviceName: "Corte",
  profName: "Mateo",
  precoEmTexto: "R$ 40,00",
  paymentMethod: "LOCAL" as const,
  paymentStatus: "PENDING" as const,
  agendamento: {
    id: "ag-1",
    inicio: "2099-01-05T13:00:00.000Z",
    fim: "2099-01-05T13:30:00.000Z",
  },
  local: "Rua A, 1",
  fuso: "America/Sao_Paulo",
  onNewBooking: vi.fn(),
};

describe("tela final: link do horário", () => {
  afterEach(cleanup);

  it("mostra o link para ver, remarcar ou cancelar", () => {
    render(<ConfirmationScreen {...base} linkDoHorario="https://brizu.app/horario#t=abc" />);
    const link = screen.getByRole("link", { name: "Ver, remarcar ou cancelar meu horário" });
    expect(link.getAttribute("href")).toBe("https://brizu.app/horario#t=abc");
  });

  it("sem link (não deu para criar), a tela segue sem o botão", () => {
    render(<ConfirmationScreen {...base} linkDoHorario={null} />);
    expect(screen.queryByRole("link", { name: /remarcar ou cancelar/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Agendamento solicitado!" })).toBeTruthy();
  });
});

describe("promessas honestas", () => {
  const ler = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");

  it("a home não promete confirmação na hora", () => {
    const home = ler("src/routes/index.tsx");
    expect(home).not.toMatch(/Confirmação na hora/i);
    expect(home).toContain(
      "O estabelecimento recebe o pedido na hora e você acompanha o horário por um link.",
    );
  });

  it("a tela de pagamento só fala do WhatsApp com condição", () => {
    const pag = ler("src/routes/agendamento.pagamento.tsx");
    expect(pag).not.toContain("Você recebe a confirmação pelo WhatsApp.");
    expect(pag).toContain("Se o estabelecimento usa o WhatsApp");
  });

  it("a rota devolve o link do horário na resposta do agendamento", () => {
    const rota = ler("src/routes/api/public/booking.ts");
    expect(rota).toContain("link_do_horario: linkDoHorario");
  });
});
