// @vitest-environment jsdom
// F27-6 fatia 4: ocupado aparece riscado, sem botão e sem motivo.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepTime } from "@/components/booking-wizard/BookingWizardSteps";

const resposta = vi.fn();
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<object>()),
  useServerFn: () => resposta,
}));
vi.mock("@/lib/availability.functions", () => ({ getPublicAvailability: vi.fn() }));

const hora = (h: string) => `2099-07-04T${h}:00.000Z`;
const montar = () =>
  render(
    <StepTime
      tz="America/Sao_Paulo"
      service={{ id: "s", shop_id: "l", duration_minutes: 30 } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      professionals={[]}
      date={new Date("2099-07-04T12:00:00.000Z")}
      onPick={() => {}}
      onOutraData={() => {}}
      avisoDeVaga={<p>convite da lista de espera</p>}
    />,
  );

afterEach(() => {
  cleanup();
  resposta.mockReset();
});

describe("horários ocupados riscados", () => {
  it("enquanto carrega mostra o esqueleto da grade, com o aviso para leitor de tela", async () => {
    resposta.mockReturnValue(new Promise(() => {}));
    montar();
    expect((await screen.findByRole("status")).textContent).toBe("Carregando os horários");
    expect(screen.getAllByTestId("esqueleto-de-horario")).toHaveLength(12);
  });

  it("aparecem na ordem, riscados e não clicáveis", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
      ocupados: [{ starts_at: hora("12:00"), professional_id: "p1", label: "09:00" }],
    });
    montar();
    const ocupado = await screen.findByTestId("horario-ocupado");
    expect(ocupado.textContent).toBe("09:00, ocupado");
    expect(ocupado.className).toContain("line-through");
    expect(screen.queryByRole("button", { name: /09:00/ })).toBeNull();
    expect(screen.getByRole("button", { name: "10:00" })).toBeTruthy();
    // o h1 da tela é o da data
    expect(screen.getByRole("heading", { level: 2, name: "Escolha o horário" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });

  it("ocupado de outro profissional não entra na grade deste", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
      ocupados: [{ starts_at: hora("12:00"), professional_id: "p2", label: "09:00" }],
    });
    montar();
    expect(await screen.findByRole("button", { name: "10:00" })).toBeTruthy();
    expect(screen.queryByTestId("horario-ocupado")).toBeNull();
    expect(screen.queryByText("convite da lista de espera")).toBeNull();
  });

  it("dia todo tomado: avisa e mostra os riscados", async () => {
    resposta.mockResolvedValue({
      estado: "sem_horarios",
      slots: [],
      ocupados: [{ starts_at: hora("12:00"), professional_id: "p1", label: "09:00" }],
    });
    montar();
    expect(await screen.findByTestId("horario-ocupado")).toBeTruthy();
    expect(screen.getByText("convite da lista de espera")).toBeTruthy();
    expect(screen.getByText("Sem horários livres neste dia.")).toBeTruthy();
  });

  it("horário livre e ocupado têm 44 px e a grade se ajusta ao espaço", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
      ocupados: [{ starts_at: hora("12:00"), professional_id: "p1", label: "09:00" }],
    });
    montar();
    const livreAgora = await screen.findByRole("button", { name: "10:00" });
    expect(livreAgora.className).toContain("min-h-11");
    expect(livreAgora.className).toContain("motion-safe:active:scale-[0.98]");
    expect(screen.getByTestId("horario-ocupado").className).toContain("min-h-11");
    expect(livreAgora.parentElement!.className).toContain("repeat(auto-fill");
  });

  it("o título do período diz quantos estão livres e quantos ocupados", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
      ocupados: [
        { starts_at: hora("12:00"), professional_id: "p1", label: "09:00" },
        { starts_at: hora("12:30"), professional_id: "p1", label: "09:30" },
      ],
    });
    montar();
    await screen.findByRole("button", { name: "10:00" });
    expect(screen.getByText(/^Manhã/).textContent).toBe("Manhã: 1 livre, 2 ocupados");
  });

  it("resposta sem a lista (servidor antigo) continua funcionando", async () => {
    resposta.mockResolvedValue({
      estado: "com_horarios",
      slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
    });
    montar();
    expect(await screen.findByRole("button", { name: "10:00" })).toBeTruthy();
    expect(screen.queryByTestId("horario-ocupado")).toBeNull();
  });
});

const montarComBusca = (onOutraData: (d: Date) => void) =>
  render(
    <StepTime
      tz="America/Sao_Paulo"
      service={{ id: "s", shop_id: "l", duration_minutes: 30 } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      professionals={[]}
      date={new Date()}
      onPick={() => {}}
      onOutraData={onOutraData}
    />,
  );
const ausente = { estado: "sem_horarios", slots: [], ocupados: [], ausentes: ["p1"] };
const livre = {
  estado: "com_horarios",
  slots: [{ starts_at: hora("13:00"), ends_at: hora("13:30"), label: "10:00" }],
};

describe("profissional não atende no dia", () => {
  it("avisa pelo nome, sem grade, e leva ao próximo dia com horário", async () => {
    resposta.mockResolvedValueOnce(ausente).mockResolvedValueOnce(ausente).mockResolvedValue(livre);
    const onOutraData = vi.fn();
    montarComBusca(onOutraData);
    expect(await screen.findByText("Ana não atende neste dia.")).toBeTruthy();
    expect(screen.queryByTestId("horario-ocupado")).toBeNull();
    expect(screen.queryByText("Sem horários livres neste dia.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver o próximo dia com horário" }));
    await waitFor(() => expect(onOutraData).toHaveBeenCalledTimes(1));
    // o primeiro dia seguinte também estava sem atendimento: escolheu o depois dele
    const dias = resposta.mock.calls.map((c) => (c[0] as { data: { dateISO: string } }).data);
    expect(dias).toHaveLength(3);
    const escolhido = onOutraData.mock.calls[0]![0] as Date;
    expect(escolhido.getDate()).toBe(Number(dias[2]!.dateISO.slice(8)));
  });

  it("dia que não deu para confirmar não é pulado", async () => {
    resposta
      .mockResolvedValueOnce(ausente)
      .mockResolvedValueOnce({ estado: "falha", slots: [] })
      .mockResolvedValue(livre);
    const onOutraData = vi.fn();
    montarComBusca(onOutraData);
    fireEvent.click(await screen.findByRole("button", { name: "Ver o próximo dia com horário" }));
    await waitFor(() => expect(resposta).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Ver o próximo dia com horário" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    expect(onOutraData).not.toHaveBeenCalled();
    expect(screen.queryByText(/Sem horários nos próximos dias/)).toBeNull();
  });

  it("teto de pedidos: não afirma que não há horário", async () => {
    resposta.mockImplementation(async (arg: { data: { professionalId: string } }) => ({
      ...ausente,
      ausentes: [arg.data.professionalId],
    }));
    const onOutraData = vi.fn();
    render(
      <StepTime
        tz="America/Sao_Paulo"
        service={{ id: "s", shop_id: "l", duration_minutes: 30 } as never}
        professional={null}
        professionals={["a", "b", "c", "d"].map((id) => ({ id, name: id }) as never)}
        date={new Date()}
        onPick={() => {}}
        onOutraData={onOutraData}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Ver o próximo dia com horário" }));
    expect(await screen.findByText(/Não deu para olhar todos os dias/)).toBeTruthy();
    expect(screen.queryByText(/Sem horários nos próximos dias/)).toBeNull();
    // 4 da tela + 42 da busca
    expect(resposta).toHaveBeenCalledTimes(46);
  });

  it("nenhum dia com horário: diz e não muda a data", async () => {
    resposta.mockResolvedValue(ausente);
    const onOutraData = vi.fn();
    montarComBusca(onOutraData);
    fireEvent.click(await screen.findByRole("button", { name: "Ver o próximo dia com horário" }));
    expect(await screen.findByText(/Sem horários nos próximos dias/)).toBeTruthy();
    expect(onOutraData).not.toHaveBeenCalled();
  });
});

const lotado = {
  estado: "sem_horarios",
  slots: [],
  ocupados: [{ starts_at: hora("12:00"), professional_id: "p1", label: "09:00" }],
};

describe("dia atendido e lotado", () => {
  it("oferece o próximo dia com horário e leva até ele", async () => {
    resposta.mockResolvedValueOnce(lotado).mockResolvedValue(livre);
    const onOutraData = vi.fn();
    montarComBusca(onOutraData);
    fireEvent.click(await screen.findByRole("button", { name: "Ver o próximo dia com horário" }));
    await waitFor(() => expect(onOutraData).toHaveBeenCalledTimes(1));
  });

  it("com um horário livre não oferece outro dia", async () => {
    resposta.mockResolvedValue(livre);
    montarComBusca(vi.fn());
    await screen.findByRole("button", { name: "10:00" });
    expect(screen.queryByRole("button", { name: "Ver o próximo dia com horário" })).toBeNull();
  });

  it("falha na consulta não vira oferta de outro dia", async () => {
    resposta.mockResolvedValue({ estado: "falha", slots: [] });
    montarComBusca(vi.fn());
    expect(await screen.findByText("Horários indisponíveis no momento.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ver o próximo dia com horário" })).toBeNull();
  });
});
