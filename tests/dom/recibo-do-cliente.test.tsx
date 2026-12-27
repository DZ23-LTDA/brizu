// @vitest-environment jsdom
/** Recibo na conta do cliente (item 1.170). */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: banco.rpc } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ReciboDoCliente } from "@/components/app/recibo-do-cliente";
import { BotaoDaSessao } from "@/components/comandas/comprovante-de-sessao";
import { agendamentosComRecibo, agendamentosComSessao, lerMinhaSessao } from "@/lib/cliente/recibo";

const RESPOSTA = {
  estabelecimento: "Salão da Bia",
  razao_social: "Bia Beleza Ltda",
  cnpj: "11222333000181",
  fuso: "America/Sao_Paulo",
  comanda: {
    id: "abcdef12-0000-4000-8000-000000000000",
    closed_at: "2026-12-20T15:00:00Z",
    total_cents: 5000,
    discount_cents: 0,
    pago_online_cents: 0,
    payment_method: "pix",
    profissional: "Ana",
  },
  itens: [{ name: "Corte", quantity: 1, total_cents: 5000 }],
  devolucoes: [{ centavos: 700, forma: "cash" }],
  estornado_cents: 0,
  em_andamento_cents: 0,
};

function abrir() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ReciboDoCliente agendamentoId="ag-1" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Recibo do atendimento" }));
}
const texto = () => (screen.getByRole("dialog").textContent ?? "").replace(/\s/g, " ");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("recibo na conta do cliente", () => {
  it("mostra o estabelecimento com CNPJ, os itens, a devolução e que não é nota fiscal", async () => {
    banco.rpc.mockResolvedValue({ data: RESPOSTA, error: null });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    const t = texto();
    expect(t).toContain("CNPJ: 11.222.333/0001-81");
    expect(t).toContain("Atendimento com Ana");
    expect(t).toContain(
      "Pago no local (PIX)R$ 50,00Devolvido no local (Dinheiro)- R$ 7,00menos R$ 7,00",
    );
    expect(t).not.toContain("Cliente:");
    expect(t).toContain("Não é nota fiscal.");
  });

  it("duas formas: R$ 30 pela internet e R$ 60 em dinheiro somam R$ 90, cada um na sua linha", async () => {
    banco.rpc.mockResolvedValue({
      data: {
        ...RESPOSTA,
        comanda: {
          ...RESPOSTA.comanda,
          total_cents: 9000,
          pago_online_cents: 3000,
          payment_method: "cash",
        },
        itens: [{ name: "Corte e barba", quantity: 1, total_cents: 9000 }],
        devolucoes: [],
      },
      error: null,
    });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(texto()).toContain(
      "TotalR$ 90,00Pago pela internetR$ 30,00Pago no local (Dinheiro)R$ 60,00",
    );
  });

  it("sessão de pacote no recibo: linha de R$ 0,00 com o pacote, e o total não muda", async () => {
    banco.rpc.mockResolvedValue({
      data: {
        ...RESPOSTA,
        pacote: { servico: "Barba", pacote: "Dez barbas", sessao: 3, total: 10 },
      },
      error: null,
    });
    abrir();
    await within(await screen.findByRole("dialog")).findByText("Total");
    expect(texto()).toContain("1× Barba, pago pelo pacote Dez barbasR$ 0,00");
    expect(texto()).toContain("TotalR$ 50,00");
  });

  it("sem recibo para esta conta: diz isso, sem inventar valores", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: null });
    abrir();
    await screen.findByText(/Não encontramos o recibo/);
    expect(texto()).not.toContain("Total");
  });

  it("falha de leitura não é 'não há recibo'", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: { message: "rede" } });
    abrir();
    await screen.findByText(/Não foi possível carregar o recibo/);
  });

  it("a lista pede em blocos de 100 e, se um falhar, não marca nenhum", async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `a${i}`);
    banco.rpc.mockResolvedValueOnce({ data: ["a1"], error: null }).mockResolvedValueOnce({
      data: null,
      error: { message: "rede" },
    });
    expect((await agendamentosComRecibo(ids)).size).toBe(0);
    expect(banco.rpc).toHaveBeenCalledTimes(2);
  });
});

const SESSAO = {
  estabelecimento: "Salão da Bia",
  razao_social: null,
  cnpj: "11222333000181",
  fuso: "America/Sao_Paulo",
  inicio: "2026-12-20T15:00:00Z",
  profissional: "Ana",
  servico: "Barba",
  pacote: "Dez barbas",
  sessao: 3,
  total: 10,
  outros_itens: false,
};

function abrirSessao() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BotaoDaSessao agendamentoId="ag-2" ler={() => lerMinhaSessao("ag-2")} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Comprovante da sessão" }));
}

describe("comprovante da sessão de pacote", () => {
  it("diz serviço, profissional, data, número da sessão e que não há valor; não se chama recibo", async () => {
    banco.rpc.mockResolvedValue({ data: SESSAO, error: null });
    abrirSessao();
    await within(await screen.findByRole("dialog")).findAllByText(/Sessão 3 de 10/);
    const t = texto();
    expect(t).toContain("Barba em 20/12/2026 às 12:00");
    expect(t).toContain("Atendimento com Ana");
    expect(t).toContain(
      "Sessão 3 de 10 do pacote Dez barbas. Sem valor a pagar neste atendimento.",
    );
    expect(t).toContain("Não é nota fiscal.");
    expect(t).not.toMatch(/recibo|R\$/i);
  });

  it("com produto no mesmo atendimento: sem valor nenhum, e manda ao recibo do estabelecimento", async () => {
    banco.rpc.mockResolvedValue({ data: { ...SESSAO, outros_itens: true }, error: null });
    abrirSessao();
    await within(await screen.findByRole("dialog")).findAllByText(/Sessão 3 de 10/);
    const t = texto();
    expect(t).toContain("Os outros itens deste atendimento estão no recibo do estabelecimento.");
    expect(t).not.toMatch(/Sem valor a pagar|R\$/);
  });

  it("devolvida ou de outra conta (o banco responde vazio): não há comprovante", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: null });
    abrirSessao();
    await screen.findByText(/Não há comprovante de sessão/);
    expect(texto()).not.toContain("Sessão 3");
  });

  it("falha de leitura não é 'não há'", async () => {
    banco.rpc.mockResolvedValue({ data: null, error: { message: "rede" } });
    abrirSessao();
    await screen.findByText(/Não foi possível carregar o comprovante/);
  });

  it("a lista de sessões e a de recibos são perguntas separadas", async () => {
    banco.rpc.mockResolvedValue({ data: ["a1"], error: null });
    await agendamentosComSessao(["a1"]);
    await agendamentosComRecibo(["a1"]);
    expect(banco.rpc.mock.calls.map((c) => c[0])).toEqual([
      "brizu_minhas_sessoes",
      "brizu_meus_recibos",
    ]);
  });
});
