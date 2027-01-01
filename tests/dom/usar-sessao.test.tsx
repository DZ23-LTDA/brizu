import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  usar: vi.fn(),
  opcoes: vi.fn(),
  erro: vi.fn(),
  sucesso: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  consumePackageSession: (arg: unknown) => mocks.usar(arg),
  listSessionOptions: () => mocks.opcoes(),
}));
// Select do Radix vira <select> nativo com o id do gatilho (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  type Props = { value?: string; id?: string; children?: ReactNode };
  const achar = (filhos: ReactNode, campo: "value" | "id"): ReactElement<Props>[] =>
    Children.toArray(filhos).flatMap((f) =>
      !isValidElement<Props>(f) ? [] : f.props[campo] ? [f] : achar(f.props.children, campo),
    );
  const Passa = ({ children }: Props) => <>{children}</>;
  return {
    Select: ({
      value,
      onValueChange,
      children,
    }: Props & { onValueChange: (v: string) => void }) => (
      <select
        id={achar(children, "id")[0]?.props.id}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
      >
        <option value="">Selecione</option>
        {achar(children, "value").map((o) => (
          <option key={o.props.value} value={o.props.value}>
            {o.props.children}
          </option>
        ))}
      </select>
    ),
    SelectItem: Passa,
    SelectContent: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});

const { UsarSessao } = await import("@/components/pacotes/usar-sessao");

const PACOTE = {
  id: "cp-1",
  nome: "5 cortes",
  cliente: "Ana",
  servicos: ["corte"],
  semValor: false,
};
const fechou = vi.fn();
const usada = vi.fn();
const abrir = async (extra: Partial<typeof PACOTE> = {}) => {
  render(
    <UsarSessao loja="shop-a" pacote={{ ...PACOTE, ...extra }} onFechar={fechou} onUsada={usada} />,
  );
  return screen.findByLabelText("Quem atendeu?");
};
const botao = () => screen.getByRole("button", { name: "Usar sessão" });
const escolher = (campo: string, value: string) =>
  fireEvent.change(screen.getByLabelText(campo), { target: { value } });
const pedidos = () => mocks.usar.mock.calls.map((c) => c[0].data);

beforeEach(() => {
  sessionStorage.clear();
  for (const m of [...Object.values(mocks), fechou, usada]) m.mockReset();
  mocks.usar.mockResolvedValue({ sessionsLeft: 4, jaUsada: false });
  mocks.opcoes.mockResolvedValue({
    profissionais: [{ id: "bia", name: "Bia" }],
    servicos: [
      { id: "corte", name: "Corte" },
      { id: "barba", name: "Barba" },
    ],
  });
});
afterEach(cleanup);

describe("usar sessão de pacote com quem atendeu (20261124003183)", () => {
  it("não usa sem escolher; um serviço só não é perguntado; clique duplo dá uma baixa", async () => {
    let soltar: (v: unknown) => void = () => {};
    mocks.usar.mockImplementation(() => new Promise((ok) => (soltar = ok)));
    await abrir();
    expect(botao()).toBeDisabled();
    escolher("Quem atendeu?", "bia");
    expect(screen.queryByLabelText("Qual serviço?")).toBeNull();
    fireEvent.click(botao());
    fireEvent.click(botao());
    expect(pedidos()).toEqual([
      {
        clientPackageId: "cp-1",
        pedidoId: expect.any(String),
        atendimento: { professionalId: "bia", serviceId: "corte" },
      },
    ]);
    await act(async () => soltar({ sessionsLeft: 4, jaUsada: false }));
    expect(mocks.sucesso).toHaveBeenCalledWith("Sessão usada. Restam 4.");
    expect(usada).toHaveBeenCalledTimes(1);
    expect(fechou).toHaveBeenCalledTimes(1);
  });

  it("pacote para todos os serviços pergunta qual", async () => {
    await abrir({ servicos: [] });
    escolher("Quem atendeu?", "bia");
    expect(botao()).toBeDisabled();
    escolher("Qual serviço?", "barba");
    fireEvent.click(botao());
    await waitFor(() => expect(fechou).toHaveBeenCalled());
    expect(pedidos()[0].atendimento).toEqual({ professionalId: "bia", serviceId: "barba" });
  });

  it("resposta perdida: repetir leva o mesmo pedido, e a baixa seguinte leva outro", async () => {
    mocks.usar.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    mocks.usar.mockResolvedValueOnce({ sessionsLeft: 4, jaUsada: true });
    await abrir();
    escolher("Quem atendeu?", "ninguem");
    fireEvent.click(botao());
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledTimes(1));
    expect(fechou).not.toHaveBeenCalled();
    cleanup();
    for (const vez of [1, 2]) {
      await abrir();
      escolher("Quem atendeu?", "ninguem");
      fireEvent.click(botao());
      await waitFor(() => expect(fechou).toHaveBeenCalledTimes(vez));
      cleanup();
    }
    expect(mocks.sucesso.mock.calls[0]![0]).toMatch(/já tinha entrado/);
    const [a, b, c] = pedidos();
    expect(a.atendimento).toBeNull();
    expect(b.pedidoId).toBe(a.pedidoId);
    expect(c.pedidoId).not.toBe(a.pedidoId);
  });

  it("sem carregar a equipe, avisa e tenta de novo", async () => {
    mocks.opcoes.mockRejectedValueOnce(new Error("fora"));
    render(<UsarSessao loja="shop-a" pacote={PACOTE} onFechar={fechou} onUsada={usada} />);
    expect(await screen.findByText(/carregar a equipe/)).toBeInTheDocument();
    expect(botao()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Tentar/ }));
    expect(await screen.findByLabelText("Quem atendeu?")).toBeInTheDocument();
  });
});
