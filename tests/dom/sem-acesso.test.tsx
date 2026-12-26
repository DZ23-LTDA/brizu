import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

/**
 * /sem-acesso é a tela que precisa aparecer justamente quando o resto falha:
 * sem o cliente do Supabase (sem configuração, pedaço que não baixou) ou sem
 * sessão ela segue com o título e fala como para visitante; com sessão, diz a
 * conta e "Sair desta conta" sai pelo cliente e leva ao login. Antes, o cliente estático (useAuth) lançava "Supabase configuration
 * missing" depois da hidratação e a raiz trocava a tela por "Algo deu errado".
 */
const navegar = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
  useNavigate: () => navegar,
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
const carregarSupabase = vi.fn();
vi.mock("@/integrations/supabase/client-sob-demanda", () => ({
  carregarSupabase: () => carregarSupabase(),
}));
// o cliente estático não pode ser tocado: se for, a falha dele derruba a tela
vi.mock("@/integrations/supabase/client", () => ({
  get supabase(): never {
    throw new Error("Supabase configuration missing: SUPABASE_URL");
  },
}));
const sair = vi.fn(async ({ signOut }: { signOut: () => Promise<unknown> }) => {
  await signOut().catch(() => undefined);
  return { ok: false };
});
vi.mock("@/lib/conta/logout", () => ({
  logoutWithLocalCleanup: (args: { signOut: () => Promise<unknown> }) => sair(args),
}));

const { Route } = await import("@/routes/sem-acesso");
const Tela = Route.options.component as () => ReactNode;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function abrir() {
  render(<Tela />);
  // a leitura da sessão é assíncrona: deixa as promessas assentarem
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const SESSAO = {
  auth: {
    getSession: () =>
      Promise.resolve({ data: { session: { user: { email: "pessoa@exemplo.test" } } } }),
    signOut: vi.fn(async () => ({ error: null })),
  },
};

describe("/sem-acesso", () => {
  it("sem o cliente do Supabase, o título fica e a tela fala como para visitante", async () => {
    carregarSupabase.mockRejectedValue(new Error("Supabase configuration missing"));
    await abrir();
    expect(
      screen.getByRole("heading", { level: 1, name: /não tem acesso a esta área/ }),
    ).toBeTruthy();
    // não afirma que alguém entrou nem oferece sair de uma conta que não leu
    expect(screen.queryByText(/Você entrou/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Sair desta conta/ })).toBeNull();
    expect(screen.getByText(/^Entrar$/)).toBeTruthy();
  });

  it("sem sessão, também como para visitante", async () => {
    carregarSupabase.mockResolvedValue({
      auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
    });
    await abrir();
    expect(screen.queryByText(/Você entrou/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Sair desta conta/ })).toBeNull();
  });

  it("com sessão, diz com qual conta a pessoa entrou e oferece sair", async () => {
    carregarSupabase.mockResolvedValue(SESSAO);
    await abrir();
    expect(screen.getByText(/Você entrou como pessoa@exemplo\.test/)).toBeTruthy();
    expect(screen.getByText(/Entrar com outra conta/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Sair desta conta/ }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sair).toHaveBeenCalledTimes(1);
    expect(SESSAO.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(navegar).toHaveBeenCalledWith({ to: "/login", replace: true });
  });
});
