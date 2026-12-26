import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { HistoricoDoAtendimento } = await import("@/components/agenda/historico-do-atendimento");

beforeEach(() => mocks.rpc.mockReset());
afterEach(cleanup);

const linha = (o: Record<string, unknown>) => ({
  criado_em: new Date().toISOString(),
  evento: "status",
  de: "confirmed",
  para: "no_show",
  quem: "Ana",
  origem: "equipe",
  motivo: null,
  ...o,
});

describe("Histórico do atendimento", () => {
  it("carrega, mostra as linhas com o nome de quem fez e pede só o atendimento", async () => {
    mocks.rpc.mockResolvedValue({
      data: [linha({}), linha({ evento: "checkin", para: "confirmed", quem: "Rui" })],
      error: null,
    });
    render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-1" />);
    expect(screen.getByRole("status").textContent).toMatch(/carregando/i);
    expect(await screen.findByText(/Falta marcada por Ana, \d{2}:\d{2}/)).toBeTruthy();
    expect(screen.getByText(/Chegada registrada por Rui/)).toBeTruthy();
    expect(mocks.rpc).toHaveBeenCalledWith("brizu_historico_do_atendimento", {
      _appointment_id: "ag-1",
    });
    expect(screen.getByRole("heading", { name: "Histórico" })).toBeTruthy();
  });

  it("vazio: diz que nada foi registrado, sem erro", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-1" />);
    expect(await screen.findByText("Nada registrado ainda.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("erro: avisa e oferece tentar de novo, que lê outra vez", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "caiu" } });
    render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-1" />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toMatch(/não foi possível carregar o histórico/i);
    mocks.rpc.mockResolvedValueOnce({ data: [linha({})], error: null });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText(/Falta marcada por Ana/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("resposta que não é lista vira erro de leitura, não tela quebrada", async () => {
    mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-1" />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/não foi possível carregar/i);
  });

  it("linha fora do contrato dentro da lista também vira erro de leitura", async () => {
    mocks.rpc.mockResolvedValue({ data: [null], error: null });
    render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-1" />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/não foi possível carregar/i);
  });

  it("com 50 registros avisa que são os mais recentes; com menos, não", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: Array.from({ length: 50 }, (_, i) => linha({ quem: `Pessoa ${i}` })),
      error: null,
    });
    const r = render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-1" />);
    expect(await screen.findByText(/Mostrando os 50 registros mais recentes/)).toBeTruthy();
    r.unmount();
    mocks.rpc.mockResolvedValueOnce({ data: [linha({})], error: null });
    render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-2" />);
    await screen.findByText(/Falta marcada por Ana/);
    expect(screen.queryByText(/mais recentes/)).toBeNull();
  });

  it("trocar de atendimento não mostra o histórico do anterior", async () => {
    let soltar!: (v: unknown) => void;
    mocks.rpc.mockResolvedValueOnce({ data: [linha({ quem: "Ana" })], error: null });
    const r = render(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-1" />);
    await screen.findByText(/por Ana/);
    mocks.rpc.mockReturnValueOnce(new Promise((ok) => (soltar = ok)));
    r.rerender(<HistoricoDoAtendimento fuso="America/Sao_Paulo" appointmentId="ag-2" />);
    expect(screen.queryByText(/por Ana/)).toBeNull();
    await act(async () => soltar({ data: [linha({ quem: "Beto" })], error: null }));
    expect(await screen.findByText(/por Beto/)).toBeTruthy();
  });
});

describe("Ver histórico: nome acessível (WCAG 2.5.3)", () => {
  it("o nome começa pelo texto visível, fechado e aberto", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    const { HistoricoSobDemanda } = await import("@/components/agenda/historico-sob-demanda");
    render(
      <HistoricoSobDemanda fuso="America/Sao_Paulo" appointmentId="ag-1" descricao="João, 14:00" />,
    );
    const fechado = screen.getByRole("button", { name: /^Ver histórico/ });
    expect(fechado.textContent?.trim()).toBe("Ver histórico");
    expect(fechado.getAttribute("aria-label")).toBe("Ver histórico de João, 14:00");
    fireEvent.click(fechado);
    const aberto = await screen.findByRole("button", { name: /^Ocultar histórico/ });
    expect(aberto.textContent?.trim()).toBe("Ocultar histórico");
    expect(aberto.getAttribute("aria-label")).toBe("Ocultar histórico de João, 14:00");
  });
});
