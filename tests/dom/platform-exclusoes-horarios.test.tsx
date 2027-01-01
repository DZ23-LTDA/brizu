import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* 1.260: antes de concluir, a plataforma vê o que segura o pedido e o que fazer para destravar. */
const m = vi.hoisted(() => ({ listar: vi.fn(), concluir: vi.fn(), cancelar: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: unknown) => ({ options: o }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/plataforma/platform-exclusoes.functions", () => ({
  DIAS_PARA_ALERTA: 10,
  platformListarPedidosDeExclusao: m.listar,
  platformConcluirPedidoDeExclusao: m.concluir,
  platformCancelarPedidoDeExclusao: m.cancelar,
  platformAvisosNaoEntregues: async () => ({ pedidos: [], concluidas: 0 }),
}));

const { Route } = await import("@/routes/_authenticated/platform.exclusoes");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const pedido = (segura: unknown, idade = 16) => ({
  id: "ped-1",
  user_id: "u1",
  email: "ana@teste.invalid",
  tipo: "pendente",
  requested_at: "2027-01-01T00:00:00Z",
  idade_dias: idade,
  atrasado: idade >= 10,
  segura,
});
const livre = {
  prazo: "2027-01-16T12:00:00Z",
  vencido: true,
  horarios: 0,
  aDevolverCents: 0,
  presos: [],
};
const botao = () => screen.findByRole<HTMLButtonElement>("button", { name: /Concluir/ });

beforeEach(() => {
  vi.restoreAllMocks();
  m.listar.mockReset();
  m.concluir.mockReset().mockResolvedValue({ ok: true, mudou: true, status: "concluida" });
});

describe("o que segura uma exclusão de conta", () => {
  it("no prazo, com horário futuro: não conclui, e diz até quando esperar", async () => {
    m.listar.mockResolvedValue([pedido({ ...livre, vencido: false, horarios: 2 }, 3)]);
    render(<Pagina />);
    expect((await botao()).disabled).toBe(true);
    expect(screen.getByText(/2 horários futuros/).textContent).toContain(
      "até 16/01/2027 (horário de Brasília)",
    );
  });

  it("vencido: a confirmação diz quantos horários caem e quanto volta, e só então cancela", async () => {
    m.listar.mockResolvedValue([pedido({ ...livre, horarios: 2, aDevolverCents: 2000 })]);
    const pergunta = vi.spyOn(window, "prompt").mockReturnValue("ana@teste.invalid");
    render(<Pagina />);
    await userEvent.click(await botao());
    const texto = String(pergunta.mock.calls[0]?.[0]).replace(/\s/g, " ");
    expect(texto).toContain("cancela 2 horários futuros");
    expect(texto).toContain("avisa os clientes e devolve R$ 20,00.");
    await waitFor(() =>
      expect(m.concluir).toHaveBeenCalledWith({
        data: { id: "ped-1", confirmacao: "ana@teste.invalid", cancelarHorarios: true },
      }),
    );
  });

  it("pagamento que não volta sozinho: segura, diz qual é e como destravar", async () => {
    const preso = {
      pagamentoId: "pg-1",
      loja: "Studio Prova",
      inicio: "20/01/2027 09:00",
      valorCents: 2000,
    };
    m.listar.mockResolvedValue([
      pedido({
        ...livre,
        horarios: 3,
        presos: [
          { ...preso, motivo: "provedor" },
          { ...preso, pagamentoId: "pg-2", motivo: "repasse" },
          { ...preso, pagamentoId: "pg-3", motivo: "ja_falhou" },
        ],
      }),
    ]);
    const { container } = render(<Pagina />);
    expect((await botao()).disabled).toBe(true);
    const texto = container.textContent!.replace(/\s/g, " ");
    expect(texto).toContain("Studio Prova, 20/01/2027 09:00, R$ 20,00");
    expect(texto).toContain("o Brizu não devolve por este meio");
    expect(texto).toContain("está sendo acertado");
    expect(texto).toContain("já foi tentada e não saiu");
    expect(texto).toContain("passar o horário a outro profissional");
    expect(texto).not.toContain("você pode concluir");
  });

  it("vencido, sem acerto em andamento: conclui, e só promete devolver o que volta sozinho", async () => {
    const preso = {
      pagamentoId: "pg-1",
      loja: "Studio Prova",
      inicio: "20/01/2027 09:00",
      valorCents: 2000,
      motivo: "ja_falhou",
    };
    m.listar.mockResolvedValue([
      pedido({ ...livre, horarios: 1, aDevolverCents: 2000, presos: [preso] }),
    ]);
    const pergunta = vi.spyOn(window, "prompt").mockReturnValue("ana@teste.invalid");
    render(<Pagina />);
    expect((await botao()).disabled).toBe(false);
    expect(screen.getByText(/o valor fica pendente para ele devolver/)).toBeTruthy();
    await userEvent.click(await botao());
    const texto = String(pergunta.mock.calls[0]?.[0]);
    expect(texto).toContain("Também cancela 1 horário futuro e avisa o cliente. ");
    expect(texto).not.toContain("devolve");
  });

  it("no prazo, o pagamento preso segura", async () => {
    const preso = { pagamentoId: "p", loja: "S", inicio: "x", valorCents: 1, motivo: "ja_falhou" };
    m.listar.mockResolvedValue([
      pedido({ ...livre, vencido: false, horarios: 1, presos: [preso] }, 3),
    ]);
    render(<Pagina />);
    expect((await botao()).disabled).toBe(true);
  });

  it("sem horário futuro, conclui como antes, sem cancelar nada", async () => {
    m.listar.mockResolvedValue([pedido(livre)]);
    vi.spyOn(window, "prompt").mockReturnValue("ana@teste.invalid");
    render(<Pagina />);
    await userEvent.click(await botao());
    await waitFor(() => expect(m.concluir.mock.calls[0]?.[0].data.cancelarHorarios).toBe(false));
  });
});
