import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Serviço ativo e visível que nenhum profissional ativo atende: some do /agendar e da Sofia. O aviso do Início
 * ganha uma linha por isso (mesmo cartão e mesma lista das outras causas), com o nome com 1 serviço e a
 * contagem com 2 ou mais; quem não gerencia a loja vê a linha sem o botão.
 */
const mocks = vi.hoisted(() => ({
  prontidao: { data: [{ ready: true, missing: [] as string[] }] as unknown },
  erroRpc: null as unknown,
  situacao: null as null | {
    servicos: unknown[];
    profissionais: unknown[];
    vinculos: unknown[];
  },
  falhaLeitura: false,
  pendente: false,
  contextos: [{ kind: "admin", shopId: "loja-1", role: "owner" }] as Array<{
    kind: string;
    shopId: string;
    role: string;
  }>,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: mocks.prontidao.data, error: mocks.erroRpc }),
  },
}));
vi.mock("@/hooks/use-estado-do-plano", () => ({
  useEstadoDoPlano: () => ({ tier: "pro", access: "ACTIVE" }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: mocks.contextos }),
}));
vi.mock("@/lib/loja/ler-vinculos-de-servicos", () => ({
  lerSituacaoDeVinculos: () => {
    if (mocks.pendente) return new Promise(() => {});
    if (mocks.falhaLeitura) return Promise.reject(new Error("rede"));
    return Promise.resolve(mocks.situacao);
  },
}));

import { AvisoDeProntidao } from "@/components/admin/aviso-de-prontidao";

const sv = (id: string, name = `Serviço ${id}`) => ({
  id,
  name,
  active: true,
  public_visible: true,
});
const ativo = { id: "p1", name: "Ana", active: true };

beforeEach(() => {
  mocks.prontidao = { data: [{ ready: true, missing: [] }] };
  mocks.erroRpc = null;
  mocks.situacao = { servicos: [], profissionais: [ativo], vinculos: [] };
  mocks.falhaLeitura = false;
  mocks.pendente = false;
  mocks.contextos = [{ kind: "admin", shopId: "loja-1", role: "owner" }];
});
afterEach(cleanup);

function abrir() {
  const cliente = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={cliente}>
      <AvisoDeProntidao shopId="loja-1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
}

describe("AvisoDeProntidao: serviço sem ninguém para atender", () => {
  it("0 serviços soltos e a RPC ok: nada aparece", async () => {
    mocks.situacao = {
      servicos: [sv("a")],
      profissionais: [ativo],
      vinculos: [{ service_id: "a", professional_id: "p1" }],
    };
    const { container } = abrir();
    // primeiro "conferindo", depois, sem problema nenhum, nada na tela
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("1 solto e a RPC ok: o aviso aparece só com essa linha, com o nome e o botão para Serviços", async () => {
    mocks.situacao = {
      servicos: [sv("a", "Corte")],
      profissionais: [ativo],
      vinculos: [],
    };
    abrir();
    expect(await screen.findByText("Corte não tem ninguém para atender")).toBeInTheDocument();
    expect(screen.getByText("Há serviços que não aparecem no agendamento")).toBeInTheDocument();
    expect(screen.queryByText(/Sua empresa ainda não aparece/)).toBeNull();
    const botao = screen.getByRole("link", { name: /Vincular profissional/ });
    expect(botao).toHaveAttribute("href", "/admin/servicos");
    // um cartão só
    expect(screen.getAllByText(/ninguém para atender/)).toHaveLength(1);
  });

  it("3 e 30 soltos: uma linha com a contagem, sem lista nem código cru", async () => {
    mocks.situacao = {
      servicos: Array.from({ length: 30 }, (_, i) => sv(String(i))),
      profissionais: [ativo],
      vinculos: [],
    };
    abrir();
    expect(await screen.findByText("30 serviços não têm ninguém para atender")).toBeInTheDocument();
    expect(screen.queryByText(/no_bookable/)).toBeNull();
  });

  it("junto de outra causa da RPC: a mesma lista, a linha do serviço vem depois", async () => {
    mocks.prontidao = {
      data: [{ ready: false, missing: ["bookings_disabled"] }],
    };
    mocks.situacao = {
      servicos: [sv("a", "Barba")],
      profissionais: [ativo],
      vinculos: [],
    };
    abrir();
    expect(await screen.findByText("Agendamento online está desligado")).toBeInTheDocument();
    expect(await screen.findByText("Barba não tem ninguém para atender")).toBeInTheDocument();
    expect(
      screen.getByText("Sua empresa ainda não aparece para agendamento online"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Falta 2 itens/)).toBeInTheDocument();
  });

  it("recepção: vê a linha sem o botão e com o pedido para avisar a gerência", async () => {
    mocks.contextos = [{ kind: "admin", shopId: "loja-1", role: "reception" }];
    mocks.situacao = {
      servicos: [sv("a", "Corte")],
      profissionais: [ativo],
      vinculos: [],
    };
    abrir();
    expect(await screen.findByText("Corte não tem ninguém para atender")).toBeInTheDocument();
    expect(screen.getByText("Avise quem gerencia o estabelecimento.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Vincular/ })).toBeNull();
  });

  it("carregando: diz que está conferindo, sem aviso de problema nem 'tudo certo'", async () => {
    mocks.pendente = true;
    abrir();
    expect(
      await screen.findByText("Conferindo se algum serviço está sem ninguém para atender…"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/não têm ninguém|não tem ninguém/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a RPC já diz que falta vínculo: a causa não aparece duas vezes", async () => {
    mocks.prontidao = {
      data: [{ ready: false, missing: ["no_bookable_service_professional"] }],
    };
    mocks.situacao = {
      servicos: [sv("a", "Corte")],
      profissionais: [ativo],
      vinculos: [],
    };
    abrir();
    expect(await screen.findByText(/Serviço sem profissional vinculado/)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText("Corte não tem ninguém para atender")).toBeNull();
    expect(screen.getByText(/Falta 1 item/)).toBeInTheDocument();
  });

  it("leitura que falha: aviso de erro com Tentar de novo, nunca vazio", async () => {
    mocks.falhaLeitura = true;
    abrir();
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Não foi possível conferir se algum serviço está sem ninguém");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });
});
