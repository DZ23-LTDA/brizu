import { act, cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

/**
 * O login sem cliente do Supabase (sem configuração, como no contraste-e2e) fica
 * de pé como para visitante: a leitura da sessão e a escuta do Auth ao abrir não
 * podem derrubar a tela. Antes, o onAuthStateChange do efeito lançava "Supabase
 * configuration missing" e a raiz trocava o login por "Algo deu errado".
 */
vi.mock("@/integrations/supabase/client", () => ({
  supabase: new Proxy(
    {},
    {
      get() {
        throw new Error("Supabase configuration missing: SUPABASE_URL");
      },
    },
  ),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    useSearch: () => ({ redirect: "/admin/agenda" }),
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

describe("login sem cliente do Supabase", () => {
  afterEach(() => cleanup());
  afterAll(() => vi.unstubAllGlobals());

  it("abre como para visitante, com o título e o formulário", async () => {
    render(<Pagina />);
    // a leitura da sessão é assíncrona: deixa as promessas assentarem
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByRole("heading", { level: 1, name: /^Acesse sua conta$/ })).toBeTruthy();
    expect(screen.getAllByLabelText(/e-mail/i).length).toBeGreaterThan(0);
  });
});
