import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A etapa de horário usa o pedido adiantado, e consulta se ele falhou. */
const consultar = vi.fn();
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: () => consultar,
}));

const { StepTime } = await import("@/components/booking-wizard/BookingWizardSteps");
const { criarHorariosAdiantados } = await import("@/components/booking-wizard/horarios-adiantados");

const service = { id: "s1", shop_id: "loja", duration_minutes: 30, name: "Corte" };
const profissional = { id: "p1", name: "Ana" };
const date = new Date(2026, 11, 11, 12);
const PEDIDO = {
  shopId: "loja",
  dateISO: "2026-12-11",
  professionalId: "p1",
  serviceId: "s1",
  durationMinutes: 30,
};
const resposta = (label: string) => ({
  slots: [{ starts_at: "2026-12-11T13:00:00Z", ends_at: "2026-12-11T13:30:00Z", label }],
  notes: [] as string[],
  estado: "com_horarios" as const,
});
const vazioPorFalha = { slots: [], notes: ["shop_not_available"], estado: "falha" as const };
const vazioDeVerdade = { slots: [], notes: ["fully_booked"], estado: "sem_horarios" as const };

function abrir(adiantados: ReturnType<typeof criarHorariosAdiantados>, tz = "America/Sao_Paulo") {
  render(
    <StepTime
      service={service as never}
      professional={profissional as never}
      professionals={[profissional as never]}
      date={date}
      onPick={() => {}}
      tz={tz}
      adiantados={adiantados as never}
    />,
  );
}

describe("etapa de horário com pedido adiantado", () => {
  beforeEach(() => {
    consultar.mockReset();
    consultar.mockResolvedValue(resposta("11:00"));
  });
  afterEach(cleanup);

  it("cliente em outro relógio: a grade diz de quem é a hora, com o primeiro horário de exemplo", async () => {
    const aparelho = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      timeZone: "America/Sao_Paulo",
    } as Intl.ResolvedDateTimeFormatOptions);
    try {
      const adiantados = criarHorariosAdiantados();
      adiantados.adiantar(PEDIDO, async () => resposta("09:00"));
      abrir(adiantados, "America/Manaus");
      expect(
        await screen.findByText(
          "horário de Manaus: 09:00 no estabelecimento são 10:00 no seu aparelho.",
        ),
      ).toBeTruthy();
    } finally {
      aparelho.mockRestore();
    }
  });

  it("mostra os horários adiantados sem consultar de novo", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => resposta("10:00"));
    abrir(adiantados);
    expect(await screen.findByText("10:00")).toBeTruthy();
    expect(consultar).not.toHaveBeenCalled();
  });

  it("pedido adiantado VAZIO por falha passageira: consulta de novo e mostra o horário (caso do dono)", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => vazioPorFalha);
    abrir(adiantados);
    expect(await screen.findByText("11:00")).toBeTruthy();
    expect(screen.queryByText(/sem horários livres/i)).toBeNull();
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("vazio sem marca do servidor (resposta antiga) não vale: consulta de novo", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => ({ slots: [], notes: [] }) as never);
    abrir(adiantados);
    expect(await screen.findByText("11:00")).toBeTruthy();
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("dia sem horário de verdade, adiantado: a mensagem certa SEM consulta extra", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => vazioDeVerdade);
    abrir(adiantados);
    expect(await screen.findByText(/sem horários livres/i)).toBeTruthy();
    expect(consultar).not.toHaveBeenCalled();
  });

  it("vazio de verdade na consulta nova: a mensagem certa, depois de consultar", async () => {
    consultar.mockResolvedValue(vazioDeVerdade);
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => vazioPorFalha);
    abrir(adiantados);
    expect(await screen.findByText(/sem horários livres/i)).toBeTruthy();
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("pedido adiantado com erro de dependência no servidor: consulta e mostra", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => ({
      slots: [],
      notes: ["availability_dependency_error"],
      estado: "falha" as const,
    }));
    abrir(adiantados);
    expect(await screen.findByText("11:00")).toBeTruthy();
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("a consulta de recuperação também com falha: erro com nova tentativa, nunca 'sem horários'", async () => {
    consultar.mockResolvedValue({
      slots: [],
      notes: ["availability_dependency_error"],
      estado: "falha",
    });
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => vazioPorFalha);
    abrir(adiantados);
    expect(await screen.findByRole("button", { name: /tentar novamente/i })).toBeTruthy();
    expect(screen.queryByText(/sem horários livres/i)).toBeNull();
  });

  it("resposta sem marca do servidor e sem horários (servidor antigo): falha, nunca 'sem horários'", async () => {
    consultar.mockResolvedValue({ slots: [], notes: ["invalid_date"] });
    abrir(criarHorariosAdiantados());
    expect(await screen.findByRole("button", { name: /tentar novamente/i })).toBeTruthy();
    expect(screen.queryByText(/sem horários livres/i)).toBeNull();
  });

  it("profissional que deixou de existir entre as consultas: falha, não dia lotado", async () => {
    consultar.mockResolvedValue({
      slots: [],
      notes: ["professional_not_found"],
      estado: "falha",
    });
    abrir(criarHorariosAdiantados());
    expect(await screen.findByRole("button", { name: /tentar novamente/i })).toBeTruthy();
  });

  it("pedido adiantado que falhou: consulta e mostra", async () => {
    const adiantados = criarHorariosAdiantados();
    adiantados.adiantar(PEDIDO, async () => {
      throw new Error("fora do ar");
    });
    abrir(adiantados);
    expect(await screen.findByText("11:00")).toBeTruthy();
    expect(consultar).toHaveBeenCalledWith({ data: PEDIDO });
  });
});
