import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3447: quem herda o número não leva a conta, e a pessoa de antes sabe o que fazer. */
const m = vi.hoisted(() => ({
  respostas: {} as Record<string, unknown>,
  rpc: vi.fn(),
  verificar: vi.fn(),
  confirmar: vi.fn(),
  vazia: vi.fn(),
  excluir: vi.fn(),
  abrirSessao: vi.fn(async () => ({ error: null })),
  sair: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: m.rpc,
    auth: {
      setSession: m.abrirSessao,
      signOut: m.sair,
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => ({}) }),
  useNavigate: () => vi.fn(),
  Link: ({ children, hash }: { children: ReactNode; hash?: string }) => (
    <a href={`#${hash ?? ""}`}>{children}</a>
  ),
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));
vi.mock("@/lib/conta/auth-otp.functions", () => ({
  sendWhatsAppOtp: vi.fn(async () => ({ ok: true })),
  verifyWhatsAppOtp: m.verificar,
  confirmarEntradaPorEmail: m.confirmar,
  comecarContaVazia: m.vazia,
}));
vi.mock("@/lib/plataforma/exclusao-de-conta.functions", () => ({ excluirMinhaConta: m.excluir }));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/hooks/use-passkey", () => ({
  usePasskey: () => ({ signIn: vi.fn() }),
  usePasskeySupport: () => ({ supported: false, platform: false }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const { toast } = await import("sonner");
const { FaixaDoNumero } = await import("@/components/conta/faixa-do-numero");
const pagina = (rota: unknown) =>
  (rota as { options: { component: ComponentType } }).options.component;
const Entrar = pagina((await import("@/routes/login")).Route);
const Excluir = pagina((await import("@/routes/_authenticated/conta.excluir")).Route);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  m.respostas = {};
  m.rpc.mockImplementation((nome: string) =>
    Promise.resolve({ data: m.respostas[nome] ?? null, error: null }),
  );
});
afterEach(cleanup);

describe("entrar com número de conta que tem e-mail, em aparelho novo", () => {
  async function ateOEmail() {
    m.verificar.mockResolvedValue({
      ok: false,
      code: "CONFIRME_O_EMAIL",
      error: "Confirme também pelo e-mail.",
      pedido: "p1",
      email: "a•••@e•••.test",
    });
    const pessoa = userEvent.setup();
    render(<Entrar />);
    await pessoa.click(screen.getByRole("button", { name: /WhatsApp/ }));
    await pessoa.type(screen.getByLabelText("Número do WhatsApp"), "11977770001");
    await pessoa.click(screen.getByRole("button", { name: "Enviar código" }));
    await pessoa.type(await screen.findByLabelText("Código de 6 dígitos"), "123456");
    await pessoa.click(screen.getByRole("button", { name: "Verificar e acessar" }));
    await screen.findByLabelText("Código do e-mail");
    return pessoa;
  }

  it("pede o código do e-mail, com o endereço mascarado, e só então entra", async () => {
    const pessoa = await ateOEmail();
    expect(screen.getByText("a•••@e•••.test")).toBeTruthy();
    expect(m.abrirSessao).not.toHaveBeenCalled();
    // o segredo deste navegador foi junto com o código do WhatsApp
    expect(m.verificar.mock.calls[0]![0].data.aparelho).toMatch(/^[0-9a-f]{64}$/);
    m.confirmar.mockResolvedValue({ ok: true, access_token: "a", refresh_token: "r" });
    await pessoa.type(screen.getByLabelText("Código do e-mail"), "654321");
    await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
    expect(m.confirmar).toHaveBeenCalledWith({ data: { pedido: "p1", code: "654321" } });
    await waitFor(() => expect(m.abrirSessao).toHaveBeenCalled());
  });

  it("“este e-mail não é meu” avisa que a conta é vazia antes de começar", async () => {
    const pessoa = await ateOEmail();
    m.vazia.mockResolvedValue({ ok: false, error: "Este número já trocou de conta." });
    await pessoa.click(screen.getByRole("button", { name: "Este e-mail não é meu" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("sem horários, pontos nem histórico");
    expect(m.vazia).not.toHaveBeenCalled();
    await pessoa.click(within(dialogo).getByRole("button", { name: "Começar conta vazia" }));
    expect(m.vazia).toHaveBeenCalledWith({ data: { pedido: "p1" } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(m.abrirSessao).not.toHaveBeenCalled();
  });
});

describe("faixa do número", () => {
  const pedido = {
    pedido_em: "2027-01-03T15:00:00.123456+00:00",
    libera_em: "2027-01-10T15:00:00Z",
    meu: false,
    posso_responder: true,
  };
  const com = (situacao: object) => {
    m.respostas.brizu_situacao_do_numero = {
      sem_porta: false,
      numero_saiu: false,
      pedido: null,
      ...situacao,
    };
    return render(<FaixaDoNumero userId="u1" />);
  };

  it("“não fui eu” explica que o número sai, e só depois tira", async () => {
    com({ pedido });
    fireEvent.click(await screen.findByRole("button", { name: "Não fui eu" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("o WhatsApp não abre mais esta conta");
    expect(m.rpc).toHaveBeenCalledTimes(1);
    m.respostas.brizu_responder_pedido_do_numero = "numero_solto";
    fireEvent.click(within(dialogo).getByRole("button", { name: "Tirar o número" }));
    expect(
      await screen.findByText(/Se você sair deste aparelho, não consegue entrar/),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Pôr e-mail e senha" })).toBeTruthy();
    expect(m.rpc.mock.calls[1]![1]).toMatchObject({
      _fui_eu: false,
      _pedido_em: pedido.pedido_em,
    });
  });

  it("“fui eu” libera na hora", async () => {
    com({ pedido });
    m.respostas.brizu_responder_pedido_do_numero = "liberado";
    fireEvent.click(await screen.findByRole("button", { name: "Fui eu" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Fui eu" })).toBeNull();
  });

  it("ataque: outro pedido no lugar do que a pessoa leu não é liberado; a tela mostra o novo", async () => {
    com({ pedido });
    const botao = await screen.findByRole("button", { name: "Fui eu" });
    m.respostas.brizu_responder_pedido_do_numero = "mudou";
    m.respostas.brizu_situacao_do_numero = {
      sem_porta: false,
      numero_saiu: false,
      pedido: { ...pedido, libera_em: "2027-01-12T15:00:00Z" },
    };
    fireEvent.click(botao);
    expect(await screen.findByText(/12\/01\/2027/)).toBeTruthy();
    expect(toast.warning).toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("aparelho mais novo vê o pedido, sem os botões; quem pediu não vê a faixa", async () => {
    com({ pedido: { ...pedido, posso_responder: false } });
    expect(await screen.findByText(/Só um aparelho mais antigo/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    const { container } = com({ pedido: { ...pedido, meu: true, posso_responder: false } });
    await waitFor(() => expect(m.rpc).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });

  it("conta que perdeu o número para outra pessoa fica sabendo", async () => {
    com({ numero_saiu: true });
    expect(await screen.findByText(/outra pessoa entrou com ele/)).toBeTruthy();
  });
});

it("excluir em aparelho a confirmar: nada foi excluído, e a tela diz o que dá para fazer", async () => {
  m.excluir.mockResolvedValue({ resultado: "a_confirmar" });
  render(<Excluir />);
  fireEvent.change(screen.getByLabelText(/Para confirmar/), { target: { value: "EXCLUIR" } });
  fireEvent.click(screen.getByRole("button", { name: "Excluir minha conta" }));
  expect(await screen.findByText("A conta não foi excluída")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("no aparelho que você já usava");
  expect(screen.getByRole("button", { name: "Apagar o que fiz neste aparelho" })).toBeTruthy();
  expect(m.sair).not.toHaveBeenCalled();
});
