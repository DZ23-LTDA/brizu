import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* R64-A: a página do convite não cria conta; quem não tem sessão vai ao cadastro e volta. */
const m = vi.hoisted(() => ({
  sessao: null as { user: { email?: string } } | null,
  semSessaoLegivel: false,
  navegar: vi.fn(),
  abrir: vi.fn(),
  reivindicar: vi.fn(),
  sair: vi.fn(),
  rpc: vi.fn(),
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
vi.mock("@/lib/loja/shop-claim.functions", () => ({
  inspectShopClaimInvite: m.abrir,
  claimShopAsAuthedUser: m.reivindicar,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: m.rpc,
    auth: {
      getSession: async () => {
        if (m.semSessaoLegivel) throw new Error("sem rede");
        return { data: { session: m.sessao }, error: null };
      },
      signOut: m.sair,
    },
  },
}));

const mod = await import("@/routes/reivindicar.convite.$token");
const Tela = (mod.Route as unknown as { options: { component: ComponentType } }).options.component;

let cache: QueryClient;
function abrirTela() {
  cache = new QueryClient();
  return render(
    <QueryClientProvider client={cache}>
      <Tela />
    </QueryClientProvider>,
  );
}

// o Checkbox mede o próprio tamanho, e o jsdom não traz ResizeObserver
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  m.daUrl = "abc123abc123";
  m.sessao = null;
  m.semSessaoLegivel = false;
  m.abrir.mockResolvedValue({
    ok: true,
    shop: { name: "Salão da Ana", city: "Recife", ramos: ["barbearia"] },
  });
  m.reivindicar.mockResolvedValue({ ok: true, shop_id: "loja-1" });
  m.sair.mockResolvedValue({ error: null });
  m.rpc.mockResolvedValue({ data: { versao: 3 }, error: null });
});

const guardar = (ate: number) =>
  localStorage.setItem("brizu.convite.posse", JSON.stringify({ token: "guardado123456", ate }));

describe("página do convite de posse", () => {
  it("sem sessão: não pede e-mail nem senha; criar conta leva ao cadastro com volta ao convite", async () => {
    abrirTela();
    fireEvent.click(await screen.findByRole("button", { name: "Criar conta" }));
    expect(document.querySelector("input")).toBeNull();
    expect(m.navegar).toHaveBeenCalledWith({
      to: "/login",
      search: { redirect: "/reivindicar/convite/continuar", cadastro: true, motivo: undefined },
    });
    // o token não vai na URL do login, que segue para o Auth e para o e-mail
    expect(JSON.stringify(m.navegar.mock.calls)).not.toContain("abc123abc123");
    expect(m.reivindicar).not.toHaveBeenCalled();
  });

  it("sessão ilegível: o convite válido abre do mesmo jeito, como sem sessão", async () => {
    m.semSessaoLegivel = true;
    abrirTela();
    expect(await screen.findByRole("button", { name: "Já tenho conta" })).toBeTruthy();
  });

  it("com sessão: mostra a conta que vai ficar com a loja e só envia depois do aceite", async () => {
    m.sessao = { user: { email: "ana@exemplo.com" } };
    abrirTela();
    expect(await screen.findByText("ana@exemplo.com")).toBeTruthy();
    const botao = screen.getByRole("button", { name: "Reivindicar meu negócio" });
    expect((botao as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Aceitar termos" }));
    fireEvent.click(botao);
    await waitFor(() => expect(m.navegar).toHaveBeenCalledWith({ to: "/escolher-contexto" }));
    expect(m.reivindicar).toHaveBeenCalledWith({
      data: { token: "abc123abc123", ramos: ["barbearia"] },
    });
  });

  it("o ramo que a importação marcou vem marcado, e a dona troca antes de receber", async () => {
    m.sessao = { user: { email: "ana@exemplo.com" } };
    abrirTela();
    const caixa = (id: string) =>
      document.querySelector(`input[value="${id}"]`) as HTMLInputElement;
    await screen.findByText("Confira o ramo do negócio");
    expect(caixa("barbearia").checked).toBe(true);
    fireEvent.click(caixa("barbearia"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Aceitar termos" }));
    fireEvent.click(screen.getByRole("button", { name: "Reivindicar meu negócio" }));
    // sem nenhum ramo: avisa e não envia
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Marque ao menos um ramo de atividade.",
    );
    expect(m.reivindicar).not.toHaveBeenCalled();
    fireEvent.click(caixa("tattoo"));
    fireEvent.click(screen.getByRole("button", { name: "Reivindicar meu negócio" }));
    await waitFor(() =>
      expect(m.reivindicar).toHaveBeenCalledWith({
        data: { token: "abc123abc123", ramos: ["tattoo"] },
      }),
    );
  });

  it("o aceite marcado vira prova: a versão do link, em nome do negócio, e só depois da posse", async () => {
    m.sessao = { user: { email: "ana@exemplo.com" } };
    abrirTela();
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Termos de Uso" }).getAttribute("href")).toBe(
        "/termos?versao=3",
      ),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Aceitar termos" }));
    expect(m.rpc).toHaveBeenCalledTimes(1);
    // o aceite que não grava não desfaz a posse: a primeira tela logada pede de novo
    m.rpc.mockResolvedValue({ data: null, error: { message: "fora" } });
    fireEvent.click(screen.getByRole("button", { name: "Reivindicar meu negócio" }));
    await waitFor(() => expect(m.navegar).toHaveBeenCalledWith({ to: "/escolher-contexto" }));
    expect(m.rpc).toHaveBeenLastCalledWith("brizu_aceitar_termos", {
      _versao: 3,
      _tela: "posse",
      _shop_id: "loja-1",
    });
    expect(m.reivindicar.mock.invocationCallOrder[0]!).toBeLessThan(
      m.rpc.mock.invocationCallOrder[1]!,
    );
  });

  it("volta do login ou do e-mail no mesmo navegador: continua com o convite guardado e o apaga no fim", async () => {
    guardar(Date.now() + 60_000);
    m.daUrl = "continuar";
    m.sessao = { user: { email: "ana@exemplo.com" } };
    abrirTela();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Aceitar termos" }));
    fireEvent.click(screen.getByRole("button", { name: "Reivindicar meu negócio" }));
    await waitFor(() => expect(m.navegar).toHaveBeenCalledWith({ to: "/escolher-contexto" }));
    expect(m.reivindicar).toHaveBeenCalledWith({
      data: { token: "guardado123456", ramos: ["barbearia"] },
    });
    expect(localStorage.length).toBe(0);
  });

  it("e-mail confirmado em outro aparelho: pede o link original, que continua valendo", async () => {
    m.daUrl = "continuar";
    abrirTela();
    expect(
      await screen.findByText(/abra de novo o link do convite.*continua valendo/),
    ).toBeTruthy();
    expect(m.abrir).not.toHaveBeenCalled();
  });

  it("convite guardado há mais de um dia não vale e é apagado", async () => {
    guardar(Date.now() - 1);
    m.daUrl = "continuar";
    abrirTela();
    expect(await screen.findByText(/abra de novo o link do convite/)).toBeTruthy();
    expect(localStorage.length).toBe(0);
  });

  it("e-mail não confirmado: diz o que fazer e que o convite continua valendo", async () => {
    m.sessao = { user: { email: "ana@exemplo.com" } };
    m.reivindicar.mockRejectedValue(new Error("email_not_confirmed"));
    abrirTela();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Aceitar termos" }));
    fireEvent.click(screen.getByRole("button", { name: "Reivindicar meu negócio" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /não tem e-mail confirmado.*continua valendo/,
    );
    expect(m.navegar).not.toHaveBeenCalled();
  });

  it("usar outra conta: sai só deste aparelho e volta pelo login", async () => {
    m.sessao = { user: { email: "ana@exemplo.com" } };
    abrirTela();
    cache.setQueryData(["da-conta-anterior"], "dado");
    fireEvent.click(await screen.findByRole("button", { name: "Usar outra conta" }));
    await waitFor(() => expect(m.navegar).toHaveBeenCalled());
    expect(m.sair).toHaveBeenCalledWith({ scope: "local" });
    // nada da conta que saiu fica para a próxima; o convite segue, porque foi o que a pessoa pediu
    expect(cache.getQueryData(["da-conta-anterior"])).toBeUndefined();
    expect(localStorage.getItem("brizu.convite.posse")).toContain("abc123abc123");
  });

  it.each([
    ["recusou", () => m.sair.mockResolvedValue({ error: new Error("fora") })],
    ["caiu", () => m.sair.mockRejectedValue(new Error("fora"))],
  ])("usar outra conta, mas a saída %s: avisa e não vai ao login", async (_, falhar) => {
    falhar();
    m.sessao = { user: { email: "ana@exemplo.com" } };
    abrirTela();
    fireEvent.click(await screen.findByRole("button", { name: "Usar outra conta" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(m.navegar).not.toHaveBeenCalled();
  });

  it("o banco recusa de vez no resgate: o convite guardado é apagado", async () => {
    guardar(Date.now() + 60_000);
    m.daUrl = "continuar";
    m.sessao = { user: { email: "ana@exemplo.com" } };
    m.reivindicar.mockRejectedValue(new Error("already_claimed"));
    abrirTela();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Aceitar termos" }));
    fireEvent.click(screen.getByRole("button", { name: "Reivindicar meu negócio" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/já foi reivindicado/);
    expect(localStorage.length).toBe(0);
  });

  it("convite já usado ou loja reivindicada: explica, sem botão de resgate", async () => {
    m.abrir.mockResolvedValue({ ok: false, error: "already_claimed" });
    abrirTela();
    expect(await screen.findByText(/já foi reivindicado/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
