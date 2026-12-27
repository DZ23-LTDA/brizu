import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Contestação de pagamento (20261124003310): a dona e a sócia veem valor, atendimento, prazo e resultado.
const m = vi.hoisted(() => ({
  lista: { data: [] as unknown, error: null as null | { message: string } },
  saldo: { data: [] as unknown, error: null as null | { message: string } },
  rpcs: [] as Array<[string, unknown]>,
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      m.rpcs.push([nome, args]);
      return Promise.resolve(nome === "brizu_saldo_negativo_da_loja" ? m.saldo : m.lista);
    },
  },
}));

import { ContestacoesDePagamento } from "@/components/agenda/contestacoes-de-pagamento";

const contestacao = (extra: Record<string, unknown> = {}) => ({
  contestacao_id: "c-1",
  atendimento_id: "ag-1",
  cliente: "Ana",
  inicio: "2026-12-01T18:00:00Z",
  valor_cents: 2000,
  situacao: "aberta",
  pede_provas: true,
  provas_ate: "2026-12-28T02:30:00Z",
  sai_do_repasse: false,
  repasse: "nao_sai",
  liquido_cents: null,
  taxa_cents: null,
  ...extra,
});
const mostrar = (extra: Record<string, unknown> = {}) => {
  m.lista = { data: [contestacao(extra)], error: null };
  render(<ContestacoesDePagamento shopId="loja-a" fuso="America/Sao_Paulo" />);
};

beforeEach(() => {
  m.lista = { data: [], error: null };
  m.saldo = { data: [], error: null };
  m.rpcs = [];
});
afterEach(cleanup);

describe("aviso de contestação de pagamento", () => {
  it("aberta com prazo: valor, de quem, até quando mandar as provas e o que acontece sem elas", async () => {
    mostrar();
    const texto = (await screen.findByRole("listitem")).textContent ?? "";
    expect(texto).toMatch(/20,00 de Ana, 01\/12\/2026 às 15:00/);
    expect(texto).toContain("contestou este pagamento no banco");
    // o dia é o do relógio do estabelecimento
    expect(texto).toContain("até 27/12/2026");
    expect(texto).toContain("Sem resposta, a chance de perder a contestação é maior");
    // o que for mandado chega ao Brizu, à Stripe e ao banco: foto só autorizada, e nunca dado de saúde
    expect(texto).toContain(
      "conversa, confirmação do horário ou, se o cliente autorizou, foto do serviço. Não mande ficha de saúde.",
    );
    const link = screen.getByRole("link", { name: /Enviar provas da contestação de Ana/ });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/wa\.me\//);
    // nome de cliente não vai na mensagem pronta
    expect(decodeURIComponent(link.getAttribute("href") ?? "")).not.toContain("Ana");
  });

  it("provas enviadas: só esperar, sem prazo nem botão", async () => {
    mostrar({ pede_provas: false });
    expect(await screen.findByText(/O banco está analisando/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("consulta do banco: diz que nada foi debitado", async () => {
    mostrar({ situacao: "consulta" });
    expect(await screen.findByText(/pediu informações.*Nada foi debitado/)).toBeTruthy();
  });

  it("ganha e perdida sem repasse a tirar: o prejuízo é do Brizu, e nada saiu do Financeiro", async () => {
    m.lista = {
      data: [
        contestacao({ situacao: "ganha", pede_provas: false }),
        contestacao({ contestacao_id: "c-2", situacao: "perdida", pede_provas: false }),
      ],
      error: null,
    };
    render(<ContestacoesDePagamento shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect(await screen.findByText(/deu razão ao estabelecimento/)).toBeTruthy();
    expect(
      screen.getByText(
        /deu razão ao cliente.*O prejuízo ficou com o Brizu: nada saiu do seu Financeiro/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("aberta em venda com a regra nova: diz antes o que acontece se perder. Sem a regra, não assusta", async () => {
    mostrar({ sai_do_repasse: true });
    expect(
      await screen.findByText(
        /Se o banco der razão ao cliente, o valor sai da sua conta de recebimentos/,
      ),
    ).toBeTruthy();
    cleanup();
    mostrar();
    await screen.findByRole("listitem");
    expect(screen.queryByText(/sai da sua conta de recebimentos/)).toBeNull();
  });

  it.each([
    [
      "perdida",
      "vai_sair",
      /19,00 vão sair da sua conta de recebimentos.*devolve a taxa de R\$\s1,00/,
    ],
    ["perdida", "sem_saldo", /ainda não tem saldo para R\$\s19,00.*o valor sai uma vez só/],
    [
      "perdida",
      "saiu",
      /19,00 saíram da sua conta.*devolveu a taxa de R\$\s1,00.*R\$\s20,00 em “Contestação perdida”/,
    ],
    ["perdida", "voltou", /voltou a dar razão ao cliente.*nada mais saiu/],
    ["ganha", "a_devolver", /mudou a decisão.*O Brizu vai devolver R\$\s19,00/],
    ["ganha", "voltou", /mudou a decisão.*19,00 voltaram à sua conta de recebimentos/],
  ])("%s, repasse %s: diz o que saiu, a taxa e o que volta", async (situacao, repasse, texto) => {
    mostrar({ situacao, repasse, liquido_cents: 1900, taxa_cents: 100, pede_provas: false });
    expect((await screen.findByRole("listitem")).textContent).toMatch(texto);
  });

  it("venda sem taxa: não fala de taxa", async () => {
    mostrar({
      situacao: "perdida",
      repasse: "saiu",
      liquido_cents: 2000,
      taxa_cents: 0,
      pede_provas: false,
    });
    expect((await screen.findByRole("listitem")).textContent).not.toContain("taxa");
  });

  it("conta negativa: valor, hora da leitura e que o Brizu não cobra de novo, mesmo sem contestação na lista", async () => {
    m.saldo = {
      data: [{ negativo_cents: 3000, lido_em: "2026-12-27T15:00:00Z", leitura_falhou: false }],
      error: null,
    };
    render(<ContestacoesDePagamento shopId="loja-a" fuso="America/Sao_Paulo" />);
    const aviso = await screen.findByText(/está negativa em R\$\s30,00/);
    expect(aviso.textContent).toMatch(/27\/12\/2026 às 12:00.*O Brizu não cobra de novo/);
  });

  it("saldo que não pôde ser lido: diz que não conferiu, nunca mostra zero", async () => {
    m.saldo = {
      data: [{ negativo_cents: 0, lido_em: null, leitura_falhou: true }],
      error: null,
    };
    render(<ContestacoesDePagamento shopId="loja-a" fuso="America/Sao_Paulo" />);
    const aviso = await screen.findByText(/Não foi possível conferir o saldo/);
    expect(aviso.textContent).not.toContain("0,00");
  });

  it("nenhuma: nada na tela. Leitura que falha nunca parece 'nenhuma'", async () => {
    m.lista = { data: null, error: { message: "caiu" } };
    render(<ContestacoesDePagamento shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não foi possível conferir se há pagamento contestado.",
    );
    m.lista = { data: [], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(m.rpcs[0]).toEqual(["brizu_contestacoes_da_loja", { _shop_id: "loja-a" }]);
  });

  it("trocou de loja: a contestação da anterior não aparece na nova", async () => {
    m.lista = { data: [contestacao()], error: null };
    const { rerender } = render(
      <ContestacoesDePagamento shopId="loja-a" fuso="America/Sao_Paulo" />,
    );
    await screen.findByText(/20,00 de Ana/);
    m.lista = { data: [], error: null };
    rerender(<ContestacoesDePagamento shopId="loja-b" fuso="America/Sao_Paulo" />);
    expect(screen.queryByText(/20,00 de Ana/)).toBeNull();
  });
});
