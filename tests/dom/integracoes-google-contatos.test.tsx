import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

/**
 * F21: o cartão "Google Contatos" da Central de Integrações diz a situação REAL (ativo, falta a
 * permissão de Contatos, conexão vencida, não conectado, sem onde conectar) e, quando o servidor não
 * consegue ler, diz que NÃO verificou: erro de leitura nunca vira "não conectado".
 */
const mocks = vi.hoisted(() => ({
  resposta: null as unknown,
  falha: false,
  provedores: [] as unknown[],
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: { id: "loja-1", timezone: "America/Manaus" },
    loading: false,
    error: null,
  }),
}));
vi.mock("@/lib/plataforma/integration-hub.functions", () => ({
  listProviders: async () => mocks.provedores,
}));
vi.mock("@/lib/clientes/google-contatos-situacao.functions", () => ({
  lerSituacaoDosContatos: async () => {
    if (mocks.falha) throw new Error("rede");
    return mocks.resposta;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));

beforeEach(() => {
  mocks.falha = false;
  mocks.resposta = null;
  mocks.provedores = [];
});
afterEach(cleanup);

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const m = (await import("@/routes/_authenticated/admin/configuracoes/integracoes")) as {
  Route: { options: { component: ComponentType } };
};
const Pagina = m.Route.options.component;

async function abrir() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>,
  );
  const titulo = await screen.findByText("Google Contatos");
  const cartao = titulo.closest("[class*='border-gold']") as HTMLElement;
  await waitFor(() => expect(within(cartao).queryByText("Verificando")).toBeNull(), {
    timeout: 8000,
  });
  return cartao;
}

describe("Central de Integrações: cartão Google Contatos", () => {
  it.each([
    ["ativo", "Conectado", /conectada e com a permissão de Contatos/i],
    ["indeterminado", "Não informado", /confirmar a situação agora/i],
    ["sem_permissao", "Falta permissão", /sem a permissão de Contatos/i],
    ["reconectar", "Com erro", /venceu ou foi retirada/i],
    ["nao_conectado", "Não configurado", null],
    ["sem_profissional", "Não informado", /cadastrado como profissional/i],
  ] as const)("situação %s mostra «%s» e o texto certo", async (situacao, selo, texto) => {
    mocks.resposta = { ok: true, situacao };
    const cartao = await abrir();
    expect(within(cartao).getByText(selo)).toBeInTheDocument();
    if (texto) expect(within(cartao).getByText(texto)).toBeInTheDocument();
    // o cartão leva a quem conecta o Google
    expect(cartao.querySelector("a[href='/admin/profissionais']")).not.toBeNull();
  });

  it("a falta de permissão é um aviso, não um erro do sistema: sem role=alert", async () => {
    mocks.resposta = { ok: true, situacao: "sem_permissao" };
    const cartao = await abrir();
    expect(within(cartao).queryByRole("alert")).toBeNull();
    // o aviso é anunciado sem interromper
    expect(within(cartao).getByRole("status").textContent).toMatch(/sem a permissão de Contatos/);
  });

  it("conexão vencida anuncia o erro (role=alert) com o que fazer", async () => {
    mocks.resposta = { ok: true, situacao: "reconectar" };
    const cartao = await abrir();
    expect(within(cartao).getByRole("alert").textContent).toMatch(/Reconecte o Google do dono/);
  });

  it("servidor sem acesso ou sem leitura NÃO vira «Não configurado»: diz que não verificou", async () => {
    for (const resposta of [
      { ok: false, error: "indisponivel" },
      { ok: false, error: "forbidden" },
    ]) {
      cleanup();
      mocks.resposta = resposta;
      const cartao = await abrir();
      expect(within(cartao).getByText("Não verificado")).toBeInTheDocument();
      expect(within(cartao).getByRole("status").textContent).toMatch(/servidor não respondeu/);
      expect(within(cartao).queryByText("Não configurado")).toBeNull();
      expect(within(cartao).queryByText("Conectado")).toBeNull();
    }
  });

  it("falha de rede também não vira «Não configurado»", async () => {
    mocks.falha = true;
    const cartao = await abrir();
    expect(within(cartao).getByText("Não verificado")).toBeInTheDocument();
  });
});

describe("Central de Integrações: última verificação", () => {
  it("sai na hora da loja (Manaus), não na do aparelho nem na de Brasília", async () => {
    mocks.provedores = [
      {
        kind: "payments",
        provider: "stripe",
        enabled: true,
        last_status: "ok",
        last_checked_at: "2026-12-01T03:20:00.000Z",
      },
    ];
    await abrir();
    expect(await screen.findByText(/última verificação: 30\/11\/2026, 23:20/)).toBeInTheDocument();
  });
});
