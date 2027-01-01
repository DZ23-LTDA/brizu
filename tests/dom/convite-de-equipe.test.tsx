import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* R64: quem recebe o convite só entra na equipe quando aceita, com a própria conta. */
const m = vi.hoisted(() => ({
  sessao: null as { user: { email?: string } } | null,
  navegar: vi.fn(),
  abrir: vi.fn(),
  aceitar: vi.fn(),
  sair: vi.fn(),
  daUrl: "abc123abc123",
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useParams: () => ({ token: m.daUrl }),
  }),
  useNavigate: () => m.navegar,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/loja/convite-de-equipe.functions", () => ({
  abrirConviteDeEquipe: m.abrir,
  aceitarConviteDeEquipe: m.aceitar,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: m.sessao }, error: null }),
      signOut: m.sair,
    },
  },
}));

const mod = await import("@/routes/empresa.convite.$token");
const Tela = (mod.Route as unknown as { options: { component: ComponentType } }).options.component;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  m.daUrl = "abc123abc123";
  m.sessao = null;
  m.abrir.mockResolvedValue({
    ok: true,
    empresa: "Estúdio da Ana",
    papel: "reception",
    emailMascarado: "b***@g***.com",
  });
  m.aceitar.mockResolvedValue({ ok: true });
  m.sair.mockResolvedValue({ error: null });
});

describe("página do convite de equipe", () => {
  it("sem sessão: diz a empresa, a função e o e-mail mascarado; o token não vai na URL do login", async () => {
    render(<Tela />);
    expect(await screen.findByRole("heading")).toHaveTextContent("Estúdio da Ana");
    expect(screen.getByText(/Recepção.*b\*\*\*@g\*\*\*\.com/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Criar conta" }));
    expect(m.navegar).toHaveBeenCalledWith({
      to: "/login",
      search: { redirect: "/empresa/convite/continuar", cadastro: true, motivo: undefined },
    });
    expect(JSON.stringify(m.navegar.mock.calls)).not.toContain("abc123abc123");
    expect(m.aceitar).not.toHaveBeenCalled();
  });

  it("com sessão: abrir não aceita; só o botão aceita, e volta do login usa o convite guardado", async () => {
    render(<Tela />).unmount();
    localStorage.setItem(
      "brizu.convite.equipe",
      JSON.stringify({ token: "guardado123456", ate: Date.now() + 60_000 }),
    );
    m.daUrl = "continuar";
    m.sessao = { user: { email: "beto@gmail.com" } };
    render(<Tela />);
    expect(await screen.findByText("beto@gmail.com")).toBeTruthy();
    expect(m.aceitar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Aceitar convite" }));
    await waitFor(() => expect(m.navegar).toHaveBeenCalledWith({ to: "/escolher-contexto" }));
    expect(m.aceitar).toHaveBeenCalledWith({ data: { token: "guardado123456" } });
    expect(localStorage.length).toBe(0);
  });

  it.each([
    ["outra_conta", /enviado para outro e-mail/],
    ["email_nao_confirmado", /não tem e-mail confirmado.*continua valendo/],
    ["ficha_indisponivel", /Peça à empresa que envie outro/],
    // estabelecimento suspenso: a pessoa convidada não fica sabendo do motivo
    ["indisponivel_agora", /^Este convite não pode ser aceito agora\. Fale com o estabelecimento/],
  ])("recusa %s: explica e continua na página", async (erro, frase) => {
    m.sessao = { user: { email: "carla@gmail.com" } };
    m.aceitar.mockResolvedValue({ ok: false, erro });
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Aceitar convite" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(frase);
    expect(m.navegar).not.toHaveBeenCalled();
  });

  it("usar outra conta: sai só deste aparelho e volta pelo login", async () => {
    m.sessao = { user: { email: "wa_5511900000001@dz23.local" } };
    render(<Tela />);
    // o endereço interno da conta do WhatsApp não aparece
    expect(await screen.findByText("sem e-mail")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Usar outra conta" }));
    await waitFor(() => expect(m.navegar).toHaveBeenCalled());
    expect(m.sair).toHaveBeenCalledWith({ scope: "local" });
  });

  it.each([
    ["convite_invalido", /não vale mais/],
    ["convite_vencido", /venceu/],
  ])("%s: explica, sem botão", async (erro, frase) => {
    m.abrir.mockResolvedValue({ ok: false, erro });
    render(<Tela />);
    expect(await screen.findByText(frase)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("aberto em outro aparelho depois de confirmar o e-mail: pede o link original", async () => {
    m.daUrl = "continuar";
    render(<Tela />);
    expect(await screen.findByText(/abra de novo o link do convite/)).toBeTruthy();
    expect(m.abrir).not.toHaveBeenCalled();
  });
});
