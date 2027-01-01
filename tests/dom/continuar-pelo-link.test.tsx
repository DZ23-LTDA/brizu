/**
 * O link do e-mail que abre a conta (20261124003577): abrir a página não pergunta nada ao Auth; só o toque usa o link. O antivírus do
 * e-mail contra o Auth de verdade está em scripts/db/prova-saida-da-dona-no-auth.sh.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  verifyOtp: vi.fn(),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
  useNavigate: () => navigate,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));

const tela = (modulo: { Route: unknown }) =>
  (modulo.Route as { options: { component: ComponentType } }).options.component;
const SenhaNova = tela(await import("@/routes/auth/senha-nova"));
const EntrarPeloLink = tela(await import("@/routes/auth/entrar-pelo-link"));

const { guardarSessaoDoLink, sessaoAbertaPeloLink } = await import("@/lib/conta/sessao-do-link");

const LINK = "a".repeat(56);
const continuar = () => screen.getByRole<HTMLButtonElement>("button", { name: "Continuar" });
async function abrir(Pagina: ComponentType, fragmento = LINK, busca = "") {
  window.history.replaceState(null, "", `/auth/x${busca}#${fragmento}`);
  render(<Pagina />);
  await act(async () => {});
}
const tocar = () => act(async () => void fireEvent.click(continuar()));

beforeEach(() => {
  auth.getSession.mockReset().mockResolvedValue({ data: { session: null } });
  guardarSessaoDoLink(undefined);
  auth.verifyOtp.mockReset().mockResolvedValue({ data: { session: null }, error: null });
  navigate.mockReset();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  ["senha nova", SenhaNova, "recovery", "Recuperar a conta"],
  ["entrada", EntrarPeloLink, "magiclink", "Entrar no Brizu"],
] as const)("%s", (_nome, Pagina, tipo, titulo) => {
  it("ATAQUE do antivírus: abrir não usa o link, que sai da barra; o endereço não escolhe o tipo", async () => {
    await abrir(Pagina, LINK, "?type=signup&token_hash=outro");
    expect(window.location.hash + window.location.search).toBe("");
    vi.stubGlobal("location", { ...window.location, replace: vi.fn() });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(titulo);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("pode sair dos outros aparelhos");
    // o link da conta de quem ataca, repassado para a pessoa entrar nela sem perceber
    expect(document.body.textContent).toContain("Se não foi você quem pediu este link, feche");
    await tocar();
    expect(auth.verifyOtp.mock.calls).toEqual([[{ type: tipo, token_hash: LINK }]]);
  });

  it("link vencido ou já usado: diz e leva a pedir outro", async () => {
    auth.verifyOtp.mockResolvedValue({ data: {}, error: { code: "otp_expired", status: 403 } });
    await abrir(Pagina);
    await tocar();
    expect(screen.getByRole("heading").textContent).toBe("Este link não vale mais");
    expect(screen.getByRole("link", { name: "Pedir outro link" }).getAttribute("href")).toBe(
      "/login",
    );
  });

  it("sem nada depois do #: o mesmo aviso, sem perguntar ao Auth", async () => {
    await abrir(Pagina, "");
    expect(screen.getByRole("heading").textContent).toBe("Este link não vale mais");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("Auth fora ou rede caída: o link continua ali para tentar de novo", async () => {
    auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { status: 500 } });
    auth.verifyOtp.mockRejectedValueOnce(new Error("sem rede"));
    await abrir(Pagina);
    for (let vez = 0; vez < 2; vez += 1) {
      await tocar();
      expect(screen.getByRole("alert").textContent).toContain("tente de novo");
      expect(continuar().disabled).toBe(false);
    }
  });

  it("outra conta aberta neste navegador: diz antes do toque", async () => {
    let responder = (_: unknown) => {};
    auth.getSession.mockReturnValue(new Promise((r) => (responder = r)));
    await abrir(Pagina);
    expect(continuar().disabled).toBe(true);
    await act(async () =>
      responder({ data: { session: { user: { email: "aberta@exemplo.com" } } } }),
    );
    expect(document.body.textContent).toContain(
      "A conta aberta@exemplo.com está aberta neste navegador. Se este link for de outra conta, ela sai daqui",
    );
    expect(continuar().disabled).toBe(false);
  });

  it("conta só de WhatsApp aberta: não mostra o endereço interno; sem ler a sessão, segue", async () => {
    auth.getSession.mockResolvedValue({
      data: { session: { user: { email: "wa_1@dz23.local" } } },
    });
    await abrir(Pagina);
    expect(document.body.textContent).toContain("Já há uma conta aberta neste navegador.");
    expect(document.body.textContent).not.toContain("dz23.local");
    cleanup();
    auth.getSession.mockRejectedValue(new Error("bloqueado"));
    await abrir(Pagina);
    expect(continuar().disabled).toBe(false);
  });
});

describe("depois do toque", () => {
  it("senha nova: vai criar a senha", async () => {
    const token = `x.${btoa(JSON.stringify({ session_id: "do-link" }))}.y`;
    auth.verifyOtp.mockResolvedValue({ data: { session: { access_token: token } }, error: null });
    await abrir(SenhaNova);
    expect(window.location.hash).toBe("");
    await tocar();
    expect(navigate).toHaveBeenCalledWith({ to: "/reset-password", replace: true });
    // a tela seguinte sabe que a sessão veio do link, e nada disso foi ao endereço nem ao aparelho
    expect(sessaoAbertaPeloLink()).toBe("do-link");
    expect(window.location.href).not.toContain("do-link");
    expect(
      JSON.stringify(window.localStorage) + JSON.stringify(window.sessionStorage),
    ).not.toContain("do-link");
  });

  it.each([
    ["volta para onde a pessoa ia", { destino: "/barbearia/agendar", em: 0 }, "/barbearia/agendar"],
    ["pedido de mais de uma hora", { destino: "/x", em: -3_600_001 }, "/escolher-contexto"],
    ["ATAQUE: endereço de fora", { destino: "//fora.exemplo", em: 0 }, "/escolher-contexto"],
    ["aberto em outro aparelho", null, "/escolher-contexto"],
  ])("entrada: %s", async (_caso, guardado, destino) => {
    if (guardado) {
      window.localStorage.setItem(
        "brizu-volta-do-link",
        JSON.stringify({ ...guardado, em: Date.now() + guardado.em }),
      );
    }
    await abrir(EntrarPeloLink);
    const replace = vi.fn();
    vi.stubGlobal("location", { ...window.location, replace });
    await tocar();
    expect(replace).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent(destino)}`);
    expect(window.localStorage.getItem("brizu-volta-do-link")).toBeNull();
  });
});
