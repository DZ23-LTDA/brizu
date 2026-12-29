/** Tela de Exclusões: o que a equipe vê quando o e-mail ao titular não chegou. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  falhas: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: object) => o }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const pedido = (id: string, email: string) => ({
  id,
  user_id: `conta-${id}`,
  email,
  tipo: "pendente",
  requested_at: "2026-12-20T00:00:00Z",
  idade_dias: 3,
  atrasado: false,
  segura: {
    prazo: "2027-01-04T00:00:00Z",
    vencido: false,
    horarios: 0,
    aDevolverCents: 0,
    presos: [],
  },
});
vi.mock("@/lib/plataforma/platform-exclusoes.functions", () => {
  const listar = async () => [pedido("p1", "um@teste.invalid"), pedido("p2", "dois@teste.invalid")];
  return {
    DIAS_PARA_ALERTA: 10,
    platformListarPedidosDeExclusao: listar,
    platformAvisosNaoEntregues: m.falhas,
    platformConcluirPedidoDeExclusao: vi.fn(),
    platformCancelarPedidoDeExclusao: vi.fn(),
  };
});

const { Route } = await import("@/routes/_authenticated/platform.exclusoes");
const Tela = (Route as unknown as { component: () => React.ReactElement }).component;

describe("Exclusões: avisos por e-mail", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("marca só o pedido sem aviso e conta as concluídas", async () => {
    m.falhas.mockResolvedValue({ pedidos: ["p2"], concluidas: 2 });
    render(<Tela />);
    const aviso = await screen.findByText("O aviso por e-mail não foi entregue.");
    expect(aviso.parentElement!.textContent).toContain("dois@teste.invalid");
    expect(screen.getAllByText("O aviso por e-mail não foi entregue.")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toMatch(/entregue:\s*2\./);
  });

  it("sem falha não há aviso nenhum", async () => {
    m.falhas.mockResolvedValue({ pedidos: [], concluidas: 0 });
    render(<Tela />);
    expect(await screen.findByText("um@teste.invalid")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sem conseguir conferir, a tela diz isso e a fila continua visível", async () => {
    m.falhas.mockRejectedValue(new Error("caiu"));
    render(<Tela />);
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível conferir");
    expect(await screen.findByText("um@teste.invalid")).toBeTruthy();
  });
});
