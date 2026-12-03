import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// B11.4 — tela de volta da Stripe: nada diz "pago" sem o servidor; Pix pendente
// aparece como aguardando; cancelado oferece tentar de novo, que reabre o Checkout.
const busca = vi.hoisted(() => ({ valor: {} as Record<string, string | undefined> }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => busca.valor,
  }),
  Link: ({ children }: { children?: ReactNode }) => <a href="#x">{children}</a>,
}));

const api = vi.hoisted(() => ({
  consultar: vi.fn(),
  pedir: vi.fn(),
  token: vi.fn(),
  guardar: vi.fn(),
}));
vi.mock("@/lib/pagamento-agendamento", async (orig) => ({
  ...(await orig<typeof import("@/lib/pagamento-agendamento")>()),
  consultarPagamento: (t: string) => api.consultar(t),
  pedirPagamento: (t: string) => api.pedir(t),
  lerToken: (p?: string | null) => api.token(p),
  guardarToken: (...a: unknown[]) => api.guardar(...a),
}));

const assign = vi.fn();

async function montar() {
  const mod = await import("@/routes/agendamento.pagamento");
  const Pagina = (mod.Route as unknown as { options: { component: ComponentType } }).options
    .component;
  render(<Pagina />);
}

beforeEach(() => {
  vi.clearAllMocks();
  busca.valor = {};
  api.token.mockReturnValue("v1.tok.sig");
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign },
  });
});

describe("tela /agendamento/pagamento", () => {
  it("pago (confirmado pelo servidor): 'Pagamento confirmado'", async () => {
    busca.valor = { status: "ok", p: "99999999-9999-4999-8999-999999999999" };
    api.consultar.mockResolvedValue("pago");
    await montar();
    expect(await screen.findByText("Pagamento confirmado")).toBeTruthy();
    expect(api.token).toHaveBeenCalledWith("99999999-9999-4999-8999-999999999999");
  }, 180_000);

  it("Pix aguardando: nunca diz pago", async () => {
    busca.valor = { status: "ok" };
    api.consultar.mockResolvedValue("aguardando");
    await montar();
    expect(await screen.findByText("Aguardando a confirmação do Pix")).toBeTruthy();
    expect(screen.queryByText("Pagamento confirmado")).toBeNull();
  }, 180_000);

  it("cancelado: 'Tentar pagar de novo' reabre o Checkout da Stripe", async () => {
    busca.valor = { status: "cancelado" };
    api.consultar.mockResolvedValue("pendente");
    api.pedir.mockResolvedValue({
      tipo: "checkout",
      url: "https://checkout.stripe.com/c/pay/cs_1",
      pagamentoId: "p",
      valorCentavos: 100,
    });
    await montar();
    fireEvent.click(await screen.findByRole("button", { name: /tentar pagar de novo/i }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_1"),
    );
    // a volta da Stripe traz ?p=<pagamento novo>: o token tem de estar nessa chave
    expect(api.guardar).toHaveBeenCalledWith("v1.tok.sig", "p");
  }, 180_000);

  it("URL que não é da Stripe não é seguida", async () => {
    busca.valor = { status: "cancelado" };
    api.consultar.mockResolvedValue("pendente");
    api.pedir.mockResolvedValue({
      tipo: "checkout",
      url: "https://checkout.stripe.com.golpe.example/x",
      pagamentoId: "p",
      valorCentavos: 100,
    });
    await montar();
    fireEvent.click(await screen.findByRole("button", { name: /tentar pagar de novo/i }));
    await screen.findByRole("alert");
    expect(assign).not.toHaveBeenCalled();
  }, 180_000);

  it("ambiente de testes com Stripe de produção bloqueada: mensagem clara", async () => {
    busca.valor = { status: "pendente", motivo: "stripe_producao_bloqueada" };
    api.consultar.mockResolvedValue("sem_cobranca");
    await montar();
    expect(await screen.findByText(/desativado neste ambiente de testes/i)).toBeTruthy();
  }, 180_000);

  it("contestado: nunca diz pago", async () => {
    busca.valor = { status: "ok" };
    api.consultar.mockResolvedValue("contestado");
    await montar();
    expect(await screen.findByText("Pagamento contestado")).toBeTruthy();
    expect(screen.queryByText("Pagamento confirmado")).toBeNull();
  }, 180_000);

  it("limite de consultas (429): mantém a tela e oferece Atualizar", async () => {
    busca.valor = { status: "ok" };
    api.consultar.mockResolvedValueOnce("aguardando").mockRejectedValue(new Error("LIMITE"));
    await montar();
    expect(await screen.findByText("Aguardando a confirmação do Pix")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /atualizar/i }));
    expect(await screen.findByText(/muitas consultas seguidas/i)).toBeTruthy();
    // a situação conhecida continua na tela
    expect(screen.getByText("Aguardando a confirmação do Pix")).toBeTruthy();
  }, 180_000);

  it("loja sem cobrança online: avisa que é no local e some o botão", async () => {
    busca.valor = { status: "pendente", motivo: "tentar_de_novo" };
    api.consultar.mockResolvedValue("sem_cobranca");
    api.pedir.mockResolvedValue({ tipo: "sem_cobranca" });
    await montar();
    fireEvent.click(await screen.findByRole("button", { name: /pagar agora/i }));
    expect(await screen.findByText(/o pagamento é feito no local/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /pagar agora/i })).toBeNull();
  }, 180_000);

  it("sem o token nesta sessão: explica que precisa do mesmo navegador", async () => {
    api.token.mockReturnValue(null);
    await montar();
    expect(await screen.findByText("Abra o pagamento pelo mesmo navegador")).toBeTruthy();
    expect(api.consultar).not.toHaveBeenCalled();
  }, 180_000);
});
