import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  papel: "owner",
  lojaDoPapel: "loja-a",
  ler: vi.fn(),
  copiar: vi.fn(),
  sucesso: vi.fn(),
  falha: vi.fn(),
  sair: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({ options: opcoes }),
  useLocation: () => ({ pathname: "/admin/clientes", searchStr: "" }),
  useNavigate: () => vi.fn(),
  Link: ({
    children,
    to,
    search,
    ...resto
  }: {
    children: ReactNode;
    to: string;
    search: { conversation: string };
  }) => (
    <a href={`${to}?conversation=${search.conversation}`} {...resto}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.falha } }));
const loja = { id: "loja-a", name: "Loja A", slug: "loja-a" };
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: loja, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [{ kind: "admin", shopId: mocks.lojaDoPapel, role: mocks.papel }],
  }),
}));
vi.mock("@/components/admin/new-client-dialog", () => ({ NewClientDialog: () => null }));
vi.mock("@/components/admin/client-groups-dialog", () => ({ ClientGroupsDialog: () => null }));
vi.mock("@/lib/clientes/clientes-da-loja", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/clientes-da-loja")>()),
  lerPaginaDeClientes: vi.fn().mockResolvedValue({ fichas: [], indicadores: [], proximo: null }),
  contarClientes: vi.fn().mockResolvedValue(0),
  contarPorSegmento: vi.fn().mockResolvedValue({}),
  fidelidadeEmUso: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/clientes/clientes-que-sumiram", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/clientes-que-sumiram")>()),
  lerClientesQueSumiram: mocks.ler,
  naoChamarMais: mocks.sair,
}));

const { Route } = await import("@/routes/_authenticated/admin/clientes");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

function sumido(id: string, mudancas: Record<string, unknown> = {}) {
  return {
    client_id: id,
    nome: `Pessoa ${id}`,
    telefone: "61999990000",
    visitas: 3,
    ultima_visita: "2026-10-01",
    dias_desde_ultima: 60,
    dias_desde_primeira: 120,
    ciclo_dias: 30,
    ciclo_proprio: true,
    ultimo_servico: "Corte",
    ultimo_profissional: "Mateo",
    conversa_id: null,
    ...mudancas,
  };
}

function abrirAba() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Pagina />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Sumiram" }));
}

beforeEach(() => {
  mocks.papel = "owner";
  mocks.lojaDoPapel = "loja-a";
  mocks.ler.mockReset();
  mocks.copiar.mockReset().mockResolvedValue(undefined);
  mocks.sucesso.mockReset();
  mocks.falha.mockReset();
  mocks.sair.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: mocks.copiar },
  });
});
afterEach(cleanup);

describe("F27-5: aba Sumiram", () => {
  it("as abas têm alvo de 44 px no toque", async () => {
    mocks.papel = "owner";
    // sem página, a consulta da aba quebrava depois do teste (erro não tratado no CI)
    mocks.ler.mockResolvedValue({ clientes: [], proximo: null });
    abrirAba();
    await waitFor(() => expect(mocks.ler).toHaveBeenCalled());
    for (const nome of ["Todos os clientes", "Sumiram"]) {
      expect(await screen.findByRole("button", { name: nome })).toHaveClass(
        "any-pointer-coarse:min-h-11",
      );
    }
  });

  it.each(["owner", "admin", "manager"])("aparece para %s", (papel) => {
    mocks.papel = papel;
    mocks.ler.mockReturnValue(new Promise(() => {}));
    abrirAba();
    expect(screen.getByRole("status", { name: /carregando clientes que sumiram/i })).toBeTruthy();
    expect(mocks.ler).toHaveBeenCalledWith("loja-a", null);
  });

  it.each([
    ["a recepção", "reception", "loja-a"],
    ["quem gerencia só OUTRA loja", "owner", "loja-b"],
  ])("não aparece para %s", (_quem, papel, lojaDoPapel) => {
    mocks.papel = papel;
    mocks.lojaDoPapel = lojaDoPapel;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Pagina />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: "Sumiram" })).toBeNull();
    expect(mocks.ler).not.toHaveBeenCalled();
  });

  it("lista nome, último atendimento, dias, critério, mensagem e conversa", async () => {
    mocks.ler.mockResolvedValue({
      clientes: [
        sumido("1", { conversa_id: "conversa-1" }),
        sumido("2", {
          visitas: 1,
          ciclo_proprio: false,
          ciclo_dias: 45,
          dias_desde_ultima: 100,
          dias_desde_primeira: 100,
        }),
      ],
      proximo: null,
    });
    abrirAba();
    expect(await screen.findByRole("heading", { name: "Pessoa 1" })).toBeTruthy();
    expect(screen.getByText("Última visita há 60 dias: Corte com Mateo.")).toBeTruthy();
    expect(
      screen.getByText(
        "Primeira visita há 100 dias: vale o padrão do estabelecimento, de 45 dias.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/^Oi, Pessoa! Aqui é a equipe de Loja A\. Faz 60 dias/)).toBeTruthy();
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/admin/atendimento?conversation=conversa-1");
    expect(screen.queryByRole("button", { name: /carregar mais/i })).toBeNull();
  });

  it("copia a mensagem da pessoa certa e avisa; sem área de transferência, orienta", async () => {
    mocks.ler.mockResolvedValue({ clientes: [sumido("1"), sumido("2")], proximo: null });
    abrirAba();
    const botao = await screen.findByRole("button", { name: "Copiar mensagem para Pessoa 2" });
    fireEvent.click(botao);
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Mensagem copiada."));
    expect(mocks.copiar).toHaveBeenCalledWith(expect.stringContaining("Oi, Pessoa!"));
    mocks.copiar.mockRejectedValueOnce(new Error("negado"));
    fireEvent.click(botao);
    await waitFor(() =>
      expect(mocks.falha).toHaveBeenCalledWith(
        "Não foi possível copiar. Selecione o texto e copie.",
      ),
    );
  });

  it("não chamar mais: confirma, grava a pessoa certa e ela sai da lista", async () => {
    mocks.ler.mockResolvedValueOnce({ clientes: [sumido("1"), sumido("2")], proximo: null });
    mocks.ler.mockResolvedValue({ clientes: [sumido("1")], proximo: null });
    abrirAba();
    fireEvent.click(await screen.findByRole("button", { name: "Não chamar mais Pessoa 2" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("Não chamar mais Pessoa 2?");
    expect(mocks.sair).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Não chamar mais" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Pessoa 2" })).toBeNull());
    expect(mocks.sair).toHaveBeenCalledTimes(1);
    expect(mocks.sair).toHaveBeenCalledWith("loja-a", "2");
    expect(mocks.sucesso).toHaveBeenCalledWith("Pessoa 2 não será mais chamado.");
  });

  it("não chamar mais é otimista: sai antes da resposta e volta se a gravação falhar", async () => {
    mocks.ler.mockResolvedValueOnce({ clientes: [sumido("1"), sumido("2")], proximo: null });
    // a releitura não responde: quem traz a pessoa de volta é a reversão
    mocks.ler.mockReturnValue(new Promise(() => {}));
    let falhar!: (e: Error) => void;
    mocks.sair.mockReturnValue(new Promise((_, rejeitar) => (falhar = rejeitar)));
    abrirAba();
    fireEvent.click(await screen.findByRole("button", { name: "Não chamar mais Pessoa 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Não chamar mais" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Pessoa 2" })).toBeNull());
    expect(mocks.sucesso).not.toHaveBeenCalled();
    falhar(new Error("x"));
    expect(await screen.findByRole("heading", { name: "Pessoa 2" })).toBeTruthy();
    expect(mocks.falha).toHaveBeenCalledWith("Não foi possível registrar o pedido. Tente de novo.");
  });

  it("duas remoções: a falha da primeira não traz de volta quem saiu depois", async () => {
    mocks.ler.mockResolvedValueOnce({
      clientes: [sumido("1"), sumido("2"), sumido("3")],
      proximo: null,
    });
    // a releitura não responde: só a reversão mexe na lista
    mocks.ler.mockReturnValue(new Promise(() => {}));
    let falhar!: (e: Error) => void;
    mocks.sair.mockReturnValueOnce(new Promise((_, rejeitar) => (falhar = rejeitar)));
    abrirAba();
    fireEvent.click(await screen.findByRole("button", { name: "Não chamar mais Pessoa 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Não chamar mais" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Pessoa 2" })).toBeNull());
    // trocar de aba e voltar libera os botões com a primeira gravação ainda no ar
    fireEvent.click(screen.getByRole("button", { name: "Todos os clientes" }));
    fireEvent.click(screen.getByRole("button", { name: "Sumiram" }));
    fireEvent.click(await screen.findByRole("button", { name: "Não chamar mais Pessoa 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Não chamar mais" }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    await act(async () => falhar(new Error("x")));
    expect(await screen.findByRole("heading", { name: "Pessoa 2" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Pessoa 1" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Pessoa 3" })).toBeTruthy();
  });

  it("não chamar mais: cancelar não grava; falha avisa e a pessoa fica", async () => {
    mocks.ler.mockResolvedValue({ clientes: [sumido("1")], proximo: null });
    mocks.sair.mockRejectedValue(new Error("x"));
    abrirAba();
    const botao = await screen.findByRole("button", { name: "Não chamar mais Pessoa 1" });
    fireEvent.click(botao);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(mocks.sair).not.toHaveBeenCalled();
    fireEvent.click(botao);
    fireEvent.click(screen.getByRole("button", { name: "Não chamar mais" }));
    await waitFor(() =>
      expect(mocks.falha).toHaveBeenCalledWith(
        "Não foi possível registrar o pedido. Tente de novo.",
      ),
    );
    expect(screen.getByRole("heading", { name: "Pessoa 1" })).toBeTruthy();
  });

  it("vazio explica a regra", async () => {
    mocks.ler.mockResolvedValue({ clientes: [], proximo: null });
    abrirAba();
    expect(await screen.findByText("Ninguém passou do tempo de voltar.")).toBeTruthy();
  });

  it("erro oferece tentar de novo", async () => {
    mocks.ler.mockRejectedValueOnce(new Error("x"));
    mocks.ler.mockResolvedValue({ clientes: [sumido("1")], proximo: null });
    abrirAba();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não foi possível carregar os clientes que sumiram.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("heading", { name: "Pessoa 1" })).toBeTruthy();
  });

  it("carregar mais usa o cursor; a falha não apaga o que já veio", async () => {
    const cursor = { ultima: "2026-10-01", id: "1" };
    mocks.ler.mockResolvedValueOnce({ clientes: [sumido("1")], proximo: cursor });
    mocks.ler.mockRejectedValueOnce(new Error("x"));
    mocks.ler.mockResolvedValue({ clientes: [sumido("2")], proximo: null });
    abrirAba();
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    expect((await screen.findByRole("alert")).textContent).toContain("carregar mais clientes");
    expect(screen.getByRole("heading", { name: "Pessoa 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("heading", { name: "Pessoa 2" })).toBeTruthy();
    expect(mocks.ler).toHaveBeenLastCalledWith("loja-a", cursor);
  });
});
