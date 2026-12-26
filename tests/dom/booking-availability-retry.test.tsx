import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Professional, Service } from "@/integrations/supabase/types-helpers";

const mocks = vi.hoisted(() => ({ fetchAvailability: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => mocks.fetchAvailability,
}));
vi.mock("@/lib/availability.functions", () => ({ getPublicAvailability: vi.fn() }));
// o widget "não sou robô" pergunta a configuração ao servidor: aqui, desligado
vi.mock("@/lib/conta/turnstile.functions", () => ({
  obterConfigTurnstile: vi.fn(async () => ({ chave: null })),
}));

import { StepTime } from "@/components/booking-wizard/BookingWizardSteps";

const professional = { id: "prof-1", name: "Profissional QA" } as Professional;
const service = {
  id: "service-1",
  shop_id: "shop-1",
  duration_minutes: 30,
} as Service;

describe("disponibilidade do agendamento", () => {
  beforeEach(() => mocks.fetchAvailability.mockReset());

  it("distingue falha de leitura de agenda cheia e permite tentar novamente", async () => {
    mocks.fetchAvailability
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ slots: [], notes: ["fully_booked"], estado: "sem_horarios" });

    render(
      <StepTime
        tz="America/Sao_Paulo"
        service={service}
        professional={professional}
        professionals={[professional]}
        date={new Date("2026-10-10T12:00:00-03:00")}
        onPick={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar todos os horários",
    );
    expect(screen.getByText("Horários indisponíveis no momento.")).toBeInTheDocument();
    expect(screen.queryByText("Sem horários livres neste dia.")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    await waitFor(() => expect(mocks.fetchAvailability).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByText("Sem horários livres neste dia.")).toBeInTheDocument();
  });
  it("sessão guardada com renovação do token falhando: aviso claro e nova tentativa, sem travar", async () => {
    // o middleware de autenticação recusa a chamada (decisão: falhar, não seguir
    // anônimo); a etapa trata como qualquer falha de leitura
    mocks.fetchAvailability
      .mockRejectedValueOnce(new Error("sessão guardada sem token"))
      .mockResolvedValueOnce({
        slots: [
          {
            starts_at: "2026-10-10T13:00:00Z",
            ends_at: "2026-10-10T13:30:00Z",
            label: "10:00",
          },
        ],
        notes: [],
        estado: "com_horarios",
      });

    render(
      <StepTime
        tz="America/Sao_Paulo"
        service={service}
        professional={professional}
        professionals={[professional]}
        date={new Date("2026-10-10T12:00:00-03:00")}
        onPick={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar todos os horários",
    );
    expect(screen.queryByText("Sem horários livres neste dia.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("button", { name: "10:00" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("consulta barrada pelo limite: pede para aguardar, sem dizer que não há horários", async () => {
    mocks.fetchAvailability.mockResolvedValue({
      slots: [],
      notes: ["too_many_requests"],
      estado: "falha",
    });

    render(
      <StepTime
        tz="America/Sao_Paulo"
        service={service}
        professional={professional}
        professionals={[professional]}
        date={new Date("2026-10-10T12:00:00-03:00")}
        onPick={vi.fn()}
      />,
    );

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("Muitas consultas em pouco tempo.");
    expect(aviso).toHaveTextContent("Aguarde alguns minutos e tente novamente.");
    expect(screen.queryByText("Sem horários livres neste dia.")).not.toBeInTheDocument();
    // uma consulta só: a tela não repete sozinha o que acabou de ser barrado
    expect(mocks.fetchAvailability).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
  });
});
