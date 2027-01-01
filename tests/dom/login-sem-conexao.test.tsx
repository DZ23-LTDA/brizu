import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

/**
 * R101: o deep link barrado por falta de conexão chega ao login com o aviso de que
 * a sessão não pôde ser confirmada (não foi deslogada à toa).
 */
const auth = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  resetPasswordForEmail: vi.fn(async () => ({ error: null })),
  getSession: vi.fn(
    async (): Promise<{ data: { session: object | null } }> => ({
      data: { session: null },
    }),
  ),
  getUser: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
  aoMudarAutenticacao: { fn: null as null | ((evento: string) => void) },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      ...auth,
      onAuthStateChange: (fn: (evento: string) => void) => {
        auth.aoMudarAutenticacao.fn = fn;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    useSearch: () => ({ motivo: "sem-conexao", redirect: "/admin/agenda" }),
  }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));
vi.mock("@/lib/conta/auth-otp.functions", () => ({
  sendWhatsAppOtp: vi.fn(),
  verifyWhatsAppOtp: vi.fn(),
  confirmarEntradaPorEmail: vi.fn(),
  comecarContaVazia: vi.fn(),
}));
vi.mock("@/lib/loja/active-context", () => ({ setActiveContextKey: vi.fn() }));
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/hooks/use-passkey", () => ({
  usePasskey: () => ({ signIn: vi.fn() }),
  usePasskeySupport: () => ({ supported: false, platform: false }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { Route } = await import("@/routes/login");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

// a caixa de marcar (Radix) mede o próprio tamanho
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

describe("login: sessão não confirmada por falta de conexão", () => {
  const locationOriginal = window.location;
  afterEach(() => {
    vi.stubGlobal("location", locationOriginal);
    cleanup();
    vi.restoreAllMocks();
    auth.getSession.mockResolvedValue({ data: { session: null } });
  });
  afterAll(() => vi.unstubAllGlobals());

  it("mostra o aviso de sem conexão numa região anunciada", () => {
    render(<Pagina />);
    expect(
      screen.getByText(/Não foi possível confirmar sua sessão \(sem conexão\)/),
    ).toBeInTheDocument();
  });

  it("sessão só local não reabre o destino sem o servidor confirmar", async () => {
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "local" } } });
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthRetryableFetchError" },
    });
    render(<Pagina />);
    await waitFor(() => expect(auth.getUser).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(local.href).toBe("http://localhost/login");
  });

  it("com o servidor confirmando, reabre o destino", async () => {
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "local" } } });
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    render(<Pagina />);
    await waitFor(() => expect(local.href).toBe("/admin/agenda"));
  });

  it("foi ligar o Google e voltou em outra conta: sai dela, avisa e não abre o destino", async () => {
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    window.sessionStorage.setItem("brizu-login-externo", "google ana");
    const access_token = `x.${btoa(JSON.stringify({ amr: [{ method: "oauth" }] }))}.x`;
    auth.getSession.mockResolvedValue({ data: { session: { access_token, user: { id: "bia" } } } });
    auth.getUser.mockResolvedValue({ data: { user: { id: "bia" } }, error: null });
    render(<Pagina />);
    expect(await screen.findByText(/outro e-mail e não foi ligado/)).toBeInTheDocument();
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" }));
    expect(local.href).toBe("http://localhost/login");
    window.sessionStorage.clear();
  });

  it("o evento SIGNED_IN também espera o servidor confirmar a sessão", async () => {
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthRetryableFetchError" },
    });
    render(<Pagina />);
    await waitFor(() => expect(auth.aoMudarAutenticacao.fn).not.toBeNull());
    auth.aoMudarAutenticacao.fn?.("SIGNED_IN");
    await waitFor(() => expect(auth.getUser).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(local.href).toBe("http://localhost/login");
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.aoMudarAutenticacao.fn?.("SIGNED_IN");
    await waitFor(() => expect(local.href).toBe("/admin/agenda"));
  });

  async function entrarComSenha() {
    window.localStorage.clear(); // o "lembrar e-mail" de um teste não pré-preenche o outro
    auth.signInWithPassword.mockClear();
    const pessoa = userEvent.setup();
    render(<Pagina />);
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), "senha-certa");
    await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalled());
  }

  it("logo após entrar com senha, falha de rede no getUser segue ao destino", async () => {
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    auth.signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthRetryableFetchError", status: 0 },
    });
    await entrarComSenha();
    await waitFor(() => expect(local.href).toBe("/admin/agenda"));
  });

  it("logo após entrar com senha, sessão recusada pelo servidor não abre o destino", async () => {
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    auth.signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    await entrarComSenha();
    await waitFor(() => expect(auth.getUser).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(local.href).toBe("http://localhost/login");
  });

  it("SIGNED_IN e o login ao mesmo tempo navegam uma vez só", async () => {
    const atribuicoes: string[] = [];
    const local = { ...locationOriginal };
    Object.defineProperty(local, "href", {
      get: () => "http://localhost/login",
      set: (v: string) => atribuicoes.push(v),
    });
    vi.stubGlobal("location", local);
    auth.signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    await entrarComSenha();
    auth.aoMudarAutenticacao.fn?.("SIGNED_IN");
    auth.aoMudarAutenticacao.fn?.("SIGNED_IN");
    await waitFor(() => expect(atribuicoes.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    expect(atribuicoes).toEqual(["/admin/agenda"]);
  });

  it("o SIGNED_IN não chama o Auth de dentro do próprio callback (deadlock)", async () => {
    auth.getUser.mockReset();
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    vi.stubGlobal("location", { ...locationOriginal, href: "http://localhost/login" });
    render(<Pagina />);
    await waitFor(() => expect(auth.aoMudarAutenticacao.fn).not.toBeNull());
    auth.aoMudarAutenticacao.fn?.("SIGNED_IN");
    expect(auth.getUser).not.toHaveBeenCalled();
    await waitFor(() => expect(auth.getUser).toHaveBeenCalled());
  });

  it("getUser que nunca responde não prende o login: passado o prazo, segue (recém autenticado)", async () => {
    // o prazo real é de 8 s; no teste ele vale 30 ms
    const original = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) =>
      original(fn, ms === 8000 ? 30 : ms)) as unknown as typeof setTimeout);
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    auth.signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.getUser.mockReset();
    auth.getUser.mockImplementation(() => new Promise(() => {}));
    await entrarComSenha();
    await waitFor(() => expect(local.href).toBe("/admin/agenda"));
  });

  it("resposta 401 atrasada de um getUser anterior ao login não bloqueia o destino", async () => {
    window.localStorage.clear();
    const original = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) =>
      original(fn, ms === 8000 ? 30 : ms)) as unknown as typeof setTimeout);
    const local = { ...locationOriginal, href: "http://localhost/login" };
    vi.stubGlobal("location", local);
    auth.getSession.mockResolvedValue({ data: { session: { access_token: "local" } } });
    let responderAntiga: (r: unknown) => void = () => {};
    auth.getUser.mockReset();
    auth.getUser.mockImplementationOnce(() => new Promise((ok) => (responderAntiga = ok)));
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.signInWithPassword.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
    auth.signInWithPassword.mockClear();
    const pessoa = userEvent.setup();
    render(<Pagina />);
    // 1ª tentativa (sessão local): fica pendente, estoura o prazo e não abre o destino
    await waitFor(() => expect(auth.getUser).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 80));
    expect(local.href).toBe("http://localhost/login");
    // entrou agora: abre o seu próprio getUser, que confirma
    await pessoa.type(screen.getByLabelText("E-mail"), "ana@exemplo.test");
    await pessoa.type(screen.getByLabelText("Senha"), "senha-certa");
    await pessoa.click(screen.getByRole("button", { name: "Entrar" }));
    await waitFor(() => expect(local.href).toBe("/admin/agenda"));
    expect(auth.getUser).toHaveBeenCalledTimes(2);
    // a resposta velha chega depois (401) e não muda nada
    responderAntiga({ data: { user: null }, error: { status: 401 } });
    await new Promise((r) => setTimeout(r, 20));
    expect(local.href).toBe("/admin/agenda");
  });
});
