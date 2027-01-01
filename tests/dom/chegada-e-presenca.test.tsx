// @vitest-environment jsdom
// Meus agendamentos: endereço, Como chegar, calendário e "Vou comparecer".
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const presenca = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/cliente/confirmar-presenca.functions", () => ({
  confirmarMinhaPresenca: (...a: unknown[]) => presenca.fn(...a),
}));

const { ChegadaEPresenca } = await import("@/components/app/chegada-e-presenca");

const horario = {
  id: "11111111-2222-4333-8444-555555555555",
  starts_at: "2099-01-02T16:00:00Z",
  ends_at: "2099-01-02T17:00:00Z",
  client_confirmed_at: null,
  status: "confirmed",
  servico: "Massagem",
  profissional: "Ana",
  loja: "Spa Lua",
  fuso: "America/Sao_Paulo",
};
const contato = {
  address: "Rua 1",
  neighborhood: null,
  city: "Brasília",
  state: "DF",
  latitude: null,
  longitude: null,
  phone: null,
  whatsapp: null,
};

beforeEach(() => {
  presenca.fn.mockReset();
});
afterEach(cleanup);

describe("ChegadaEPresenca", () => {
  it("mostra endereço, Como chegar e calendário com o horário e o local", () => {
    render(<ChegadaEPresenca horario={horario} contato={contato} />);
    expect(screen.getByText("Rua 1, Brasília, DF")).toBeTruthy();
    expect(
      decodeURIComponent(screen.getByRole("link", { name: /como chegar/i }).getAttribute("href")!),
    ).toContain("Rua 1, Brasília, DF");
    const ics = decodeURIComponent(
      screen.getByRole("link", { name: "Salvar no calendário" }).getAttribute("href")!,
    );
    expect(ics).toContain("SUMMARY:Massagem com Ana — Spa Lua");
    expect(ics).toContain("DTEND:20990102T170000Z");
    expect(screen.getByRole("link", { name: /google agenda/i })).toBeTruthy();
  });

  it("loja fora da vitrine (sem endereço): sem Como chegar, calendário e presença seguem", () => {
    render(<ChegadaEPresenca horario={horario} contato={null} />);
    expect(screen.queryByRole("link", { name: /como chegar/i })).toBeNull();
    expect(screen.getByRole("link", { name: "Salvar no calendário" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Vou comparecer" })).toBeTruthy();
  });

  it("sem o fim do horário não há calendário (nada inventado)", () => {
    render(<ChegadaEPresenca horario={{ ...horario, ends_at: null }} contato={contato} />);
    expect(screen.queryByRole("link", { name: "Salvar no calendário" })).toBeNull();
    expect(screen.getByRole("link", { name: /como chegar/i })).toBeTruthy();
  });

  it("Vou comparecer confirma e vira texto", async () => {
    presenca.fn.mockResolvedValue({ ok: true });
    render(<ChegadaEPresenca horario={horario} contato={contato} />);
    fireEvent.click(screen.getByRole("button", { name: "Vou comparecer" }));
    expect(await screen.findByText("Presença confirmada. Até lá!")).toBeTruthy();
    expect(presenca.fn).toHaveBeenCalledWith({ data: { appointmentId: horario.id } });
    expect(screen.queryByRole("button", { name: "Vou comparecer" })).toBeNull();
  });

  it("já confirmada antes: só o texto, sem botão", () => {
    render(
      <ChegadaEPresenca
        horario={{ ...horario, client_confirmed_at: "2099-01-01T10:00:00Z" }}
        contato={contato}
      />,
    );
    expect(screen.getByText("Presença confirmada. Até lá!")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Vou comparecer" })).toBeNull();
  });

  it("falha: avisa e deixa tentar de novo", async () => {
    presenca.fn.mockRejectedValueOnce(new Error("rede")).mockResolvedValueOnce({ ok: true });
    render(<ChegadaEPresenca horario={horario} contato={contato} />);
    fireEvent.click(screen.getByRole("button", { name: "Vou comparecer" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Não foi possível confirmar agora. Tente de novo.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Vou comparecer" }));
    await waitFor(() => expect(screen.getByText("Presença confirmada. Até lá!")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("horário já encerrado: diz isso e não confirma", async () => {
    presenca.fn.mockResolvedValue({ ok: false, motivo: "encerrado" });
    render(<ChegadaEPresenca horario={horario} contato={contato} />);
    fireEvent.click(screen.getByRole("button", { name: "Vou comparecer" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Este horário já passou ou foi encerrado.",
    );
    expect(screen.getByRole("button", { name: "Vou comparecer" })).toBeTruthy();
  });

  it("agendamento que não é da conta: diz que não encontrou, sem culpar o horário", async () => {
    presenca.fn.mockResolvedValue({ ok: false, motivo: "nao_encontrado" });
    render(<ChegadaEPresenca horario={horario} contato={contato} />);
    fireEvent.click(screen.getByRole("button", { name: "Vou comparecer" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Não encontramos este agendamento na sua conta.",
    );
  });

  it("a lista recarregou com a presença já confirmada no banco: vira texto", () => {
    const { rerender } = render(<ChegadaEPresenca horario={horario} contato={contato} />);
    expect(screen.getByRole("button", { name: "Vou comparecer" })).toBeTruthy();
    rerender(
      <ChegadaEPresenca
        horario={{ ...horario, client_confirmed_at: "2099-01-01T10:00:00Z" }}
        contato={contato}
      />,
    );
    expect(screen.getByText("Presença confirmada. Até lá!")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Vou comparecer" })).toBeNull();
  });

  describe("avisar atraso", () => {
    afterEach(() => vi.useRealTimers());
    const comWhats = { ...contato, phone: "61999990000" };

    it("no dia do horário, com WhatsApp da loja: botão com a mensagem pronta", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2099-01-02T12:00:00Z"));
      render(<ChegadaEPresenca horario={horario} contato={comWhats} />);
      const href = screen
        .getByRole("link", { name: /avisar que vou atrasar/i })
        .getAttribute("href")!;
      expect(decodeURIComponent(href)).toContain(
        "Vou me atrasar uns minutos para o meu horário das 13:00",
      );
    });

    it("com WhatsApp de contato e telefone fixo: a conversa vai para o WhatsApp de contato", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(horario.starts_at));
      render(
        <ChegadaEPresenca
          horario={horario}
          contato={{ ...contato, phone: "6133334444", whatsapp: "61988880000" }}
        />,
      );
      const aviso = screen.getByRole("link", { name: /avisar que vou atrasar/i });
      expect(aviso.getAttribute("href")).toContain("https://wa.me/5561988880000?");
    });

    it("em outro dia ou sem WhatsApp: sem o botão", () => {
      render(<ChegadaEPresenca horario={horario} contato={comWhats} />);
      expect(screen.queryByRole("link", { name: /avisar que vou atrasar/i })).toBeNull();
      cleanup();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2099-01-02T12:00:00Z"));
      render(<ChegadaEPresenca horario={horario} contato={contato} />);
      expect(screen.queryByRole("link", { name: /avisar que vou atrasar/i })).toBeNull();
    });

    it("tela aberta na virada do dia: o botão aparece quando o relógio entra no dia do horário", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2099-01-02T02:50:00Z")); // 23:50 do dia 1 em Brasília
      render(<ChegadaEPresenca horario={horario} contato={comWhats} />);
      expect(screen.queryByRole("link", { name: /avisar que vou atrasar/i })).toBeNull();
      act(() => {
        vi.setSystemTime(new Date("2099-01-02T03:10:00Z")); // 00:10 do dia 2
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByRole("link", { name: /avisar que vou atrasar/i })).toBeTruthy();
    });
  });

  it("estabelecimento em modo somente leitura: diz que não aceita alterações agora", async () => {
    presenca.fn.mockResolvedValue({ ok: false, motivo: "somente_leitura" });
    render(<ChegadaEPresenca horario={horario} contato={contato} />);
    fireEvent.click(screen.getByRole("button", { name: "Vou comparecer" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "O estabelecimento não está aceitando alterações pelo app agora. Fale com o estabelecimento.",
    );
  });

  describe("agendamento pendente vai ao calendário como 'a confirmar'", () => {
    it("pendente: título com 'A confirmar' e STATUS:TENTATIVE; confirmado: evento normal", () => {
      render(<ChegadaEPresenca horario={{ ...horario, status: "pending" }} contato={contato} />);
      const ics = decodeURIComponent(
        screen.getByRole("link", { name: "Salvar no calendário" }).getAttribute("href")!,
      );
      expect(ics).toContain("SUMMARY:A confirmar: Massagem com Ana — Spa Lua");
      expect(ics).toContain("STATUS:TENTATIVE");
      const google = new URL(
        screen.getByRole("link", { name: /google agenda/i }).getAttribute("href")!,
      );
      expect(google.searchParams.get("text")).toBe("A confirmar: Massagem com Ana — Spa Lua");
      cleanup();
      render(<ChegadaEPresenca horario={horario} contato={contato} />);
      const normal = decodeURIComponent(
        screen.getByRole("link", { name: "Salvar no calendário" }).getAttribute("href")!,
      );
      expect(normal).toContain("SUMMARY:Massagem com Ana — Spa Lua");
      expect(normal).not.toContain("TENTATIVE");
      expect(normal).not.toContain("A confirmar");
    });
  });
});
