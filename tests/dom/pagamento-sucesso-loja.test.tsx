import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * TEC-11: a tela de retorno do checkout só diz "Pagamento aprovado" quando o
 * servidor conferiu ESTA sessão na Stripe. O estado do plano da loja (já em
 * teste ou ativa) não conta, e sem sessão no endereço ela não afirma nada.
 */

const LOJA = "00000000-0000-4000-8000-00000000000a";
const SESSAO = "cs_test_a1B2c3D4e5F6g7H8";

type Busca = { loja?: string; sessao?: string };
type Opcoes = {
  component: () => ReactNode;
  validateSearch: (s: Record<string, unknown>) => Busca;
};

const mocks = vi.hoisted(() => ({
  opcoes: null as Opcoes | null,
  search: {} as Busca,
  respostas: [] as Array<{ estado: string } | Error>,
  chamadas: [] as Array<{ loja: string; sessao: string }>,
  carregandoLogin: false,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Opcoes) => {
    mocks.opcoes = opcoes;
    return { ...opcoes, useSearch: () => mocks.search };
  },
  Link: ({ children }: { children: ReactNode }) => <a href="#">{children}</a>,
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () =>
    mocks.carregandoLogin
      ? { user: null, loading: true }
      : { user: { id: "00000000-0000-4000-8000-0000000000d0" }, loading: false },
}));
vi.mock("@/lib/financeiro/billing/confirmacao-do-checkout.functions", () => ({
  confirmarCheckoutDoPlano: async ({ data }: { data: { loja: string; sessao: string } }) => {
    mocks.chamadas.push(data);
    const r = mocks.respostas.length > 1 ? mocks.respostas.shift()! : mocks.respostas[0];
    if (r instanceof Error) throw r;
    return r;
  },
}));

await import("@/routes/_authenticated/app/pagamento.sucesso");

function renderizar() {
  const Tela = mocks.opcoes!.component;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

describe("tela de retorno do checkout do plano (TEC-11)", () => {
  beforeEach(() => {
    mocks.search = { loja: LOJA, sessao: SESSAO };
    mocks.respostas = [];
    mocks.chamadas = [];
    mocks.carregandoLogin = false;
  });

  it("aprovado só quando o servidor confirma a sessão desta loja", async () => {
    mocks.respostas = [{ estado: "aprovado" }];
    renderizar();
    expect(await screen.findByText("Pagamento aprovado")).toBeInTheDocument();
    expect(mocks.chamadas[0]).toEqual({ loja: LOJA, sessao: SESSAO });
  });

  it("retorno repetido (recarregar ou abrir de novo o mesmo endereço): cada abertura só consulta, com o mesmo resultado", async () => {
    // o evento "voltei do checkout" chega duas vezes para a mesma sessão: a tela
    // não aprova nada por conta própria, só pergunta ao servidor de novo, com os
    // mesmos dados, e mostra o mesmo estado (a confirmação é só leitura)
    mocks.respostas = [{ estado: "aprovado" }];
    const primeira = renderizar();
    expect(await screen.findByText("Pagamento aprovado")).toBeInTheDocument();
    primeira.unmount();
    renderizar();
    expect(await screen.findByText("Pagamento aprovado")).toBeInTheDocument();
    expect(mocks.chamadas).toEqual([
      { loja: LOJA, sessao: SESSAO },
      { loja: LOJA, sessao: SESSAO },
    ]);
  });

  it("sem sessão no endereço (loja já em teste ou ativa): não afirma pagamento", async () => {
    mocks.search = { loja: LOJA };
    renderizar();
    expect(await screen.findByText("Ainda não confirmamos")).toBeInTheDocument();
    expect(mocks.chamadas).toEqual([]);
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
  });

  it("checkout não concluído (aberto ou expirado): não afirma pagamento", async () => {
    mocks.respostas = [{ estado: "nao_concluido" }];
    renderizar();
    expect(await screen.findByText("Ainda não confirmamos")).toBeInTheDocument();
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
  });

  it("sessão de outra loja ou de outro usuário: não afirma pagamento", async () => {
    mocks.respostas = [{ estado: "nao_vinculado" }];
    renderizar();
    expect(await screen.findByText("Ainda não confirmamos")).toBeInTheDocument();
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
  });

  it("Pix ainda processando: mostra confirmando e só aprova quando o servidor confirmar", async () => {
    mocks.respostas = [{ estado: "processando" }, { estado: "aprovado" }];
    renderizar();
    expect(await screen.findByText("Confirmando o pagamento…")).toBeInTheDocument();
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Pagamento aprovado")).toBeInTheDocument(), {
      timeout: 9000,
    });
  }, 15_000);

  it("Stripe fora ou erro de rede: diz que não conseguiu conferir, sem afirmar nada", async () => {
    mocks.respostas = [new Error("rede caiu")];
    renderizar();
    expect(await screen.findByText("Não conseguimos conferir agora")).toBeInTheDocument();
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
  });

  it("sessão de mais de um dia: manda conferir o plano, sem afirmar cobrança", async () => {
    mocks.respostas = [{ estado: "expirada" }];
    renderizar();
    expect(await screen.findByText("Endereço de confirmação antigo")).toBeInTheDocument();
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
    expect(screen.queryByText(/nada foi cobrado/)).not.toBeInTheDocument();
  });

  it("login ainda carregando, mesmo sem parâmetros: estado neutro, sem conclusão negativa", () => {
    mocks.carregandoLogin = true;
    mocks.search = {};
    renderizar();
    expect(screen.getByText("Carregando…")).toBeInTheDocument();
    expect(screen.queryByText("Ainda não confirmamos")).not.toBeInTheDocument();
    expect(mocks.chamadas).toEqual([]);
  });

  it("indisponível no servidor também não vira aprovado", async () => {
    mocks.respostas = [{ estado: "indisponivel" }];
    renderizar();
    expect(await screen.findByText("Não conseguimos conferir agora")).toBeInTheDocument();
  });

  it("só aceita uuid em ?loja= e id de sessão da Stripe em ?sessao=", () => {
    const validar = mocks.opcoes!.validateSearch;
    expect(validar({ loja: LOJA, sessao: SESSAO })).toEqual({ loja: LOJA, sessao: SESSAO });
    expect(validar({ loja: "qualquer", sessao: "{CHECKOUT_SESSION_ID}" })).toEqual({
      loja: undefined,
      sessao: undefined,
    });
    expect(validar({ loja: 1, sessao: "cs_live_<script>" })).toEqual({
      loja: undefined,
      sessao: undefined,
    });
  });
});
