import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Devolução que falhou depois de pedida: a gestão é avisada até alguém resolver.
const m = vi.hoisted(() => ({
  falhas: { data: [] as unknown, error: null as null | { message: string } },
  decisao: { data: true as unknown, error: null as null | { message: string } },
  rpcs: [] as Array<[string, unknown]>,
  filtros: [] as unknown[][],
  estornar: vi.fn(),
  ok: vi.fn(),
  erro: vi.fn(),
  aviso: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: m.ok, error: m.erro, warning: m.aviso } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/payments-api", () => ({ paymentsClient: { requestRefund: m.estornar } }));
vi.mock("@/integrations/supabase/client", () => {
  const q = {
    select: () => q,
    eq: (...a: unknown[]) => {
      m.filtros.push(a);
      return q;
    },
    then: (ok: (v: unknown) => unknown) =>
      Promise.resolve({
        data: [
          {
            id: "pag-1",
            status: "PAID",
            amount_cents: 2000,
            refunded_cents: 0,
            method: "CARD",
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
        error: null,
      }).then(ok),
  };
  return {
    supabase: {
      from: () => q,
      rpc: (nome: string, args: unknown) => {
        m.rpcs.push([nome, args]);
        return Promise.resolve(nome === "brizu_ficar_com_o_valor" ? m.decisao : m.falhas);
      },
    },
  };
});

import { DevolucoesQueFalharam } from "@/components/agenda/devolucoes-que-falharam";

const falha = (extra: Record<string, unknown> = {}) => ({
  estorno_id: "est-1",
  pagamento_id: "pag-1",
  atendimento_id: "ag-1",
  cliente: "Ana",
  inicio: "2026-12-01T18:00:00Z",
  situacao: "canceled",
  valor_cents: 2000,
  fora_do_livro_cents: 0,
  pode_devolver: true,
  contestacao: null,
  precisa_voltar: false,
  ...extra,
});
const leituras = () => m.rpcs.filter(([n]) => n === "brizu_devolucoes_que_falharam").length;

beforeEach(() => {
  vi.clearAllMocks();
  m.falhas = { data: [falha()], error: null };
  m.decisao = { data: true, error: null };
  m.rpcs = [];
  m.filtros = [];
  m.estornar.mockResolvedValue({ status: "REFUNDED" });
});
afterEach(cleanup);

describe("aviso de devolução que falhou", () => {
  it("a dona vê o valor e de quem é, e devolve de novo ESTE pagamento; o aviso é relido", async () => {
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect((await screen.findByRole("alert")).textContent).toContain("1 devolução não foi feita.");
    expect(screen.getByText(/20,00 de Ana/)).toBeTruthy();
    expect(screen.queryByText(/não estão no Financeiro/)).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Estornar" }));
    expect(m.filtros).toContainEqual(["id", "pag-1"]);
    const caixa = await screen.findByRole("alertdialog");
    expect(caixa.textContent).not.toContain("O cliente faltou");
    m.falhas = { data: [], error: null };
    fireEvent.click(within(caixa).getByRole("button", { name: "Estornar" }));
    await waitFor(() => expect(screen.queryByText(/devolução não foi feita/)).toBeNull());
    expect(m.estornar).toHaveBeenCalledWith("pag-1", undefined, expect.any(String));
  });

  it("a data e a hora são as do relógio do estabelecimento", async () => {
    m.falhas = { data: [falha({ inicio: "2026-12-20T02:30:00Z" })], error: null };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Manaus" />);
    expect(await screen.findByText(/19\/12\/2026 às 22:30/)).toBeTruthy();
  });

  it("falta: antes de devolver, a tela diz que a cobrança já calculada não aumenta", async () => {
    m.falhas = { data: [falha({ situacao: "no_show" })], error: null };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    fireEvent.click(await screen.findByRole("button", { name: "Estornar" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain(
      "se houver cobrança da falta, ela continua com o valor já calculado e não aumenta com esta devolução",
    );
  });

  it("valor fora do Financeiro: diz quanto e o que acontece se ficar com ele", async () => {
    m.falhas = { data: [falha({ fora_do_livro_cents: 1500 })], error: null };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect(
      await screen.findByText(
        /15,00 não estão no Financeiro: se ficar com o valor, entram como receita/,
      ),
    ).toBeTruthy();
  });

  it("ficar com o valor: grava a decisão e relê; se falhar, avisa e o aviso continua", async () => {
    m.decisao = { data: null, error: { message: "caiu" } };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    const botao = await screen.findByRole("button", { name: /Ficar com o valor de Ana/ });
    fireEvent.click(botao);
    await waitFor(() => expect(m.erro).toHaveBeenCalled());
    expect(leituras()).toBe(1);
    m.decisao = { data: true, error: null };
    m.falhas = { data: [], error: null };
    fireEvent.click(botao);
    await waitFor(() => expect(screen.queryByText(/devolução não foi feita/)).toBeNull());
    expect(m.rpcs).toContainEqual(["brizu_ficar_com_o_valor", { _estorno_id: "est-1" }]);
    expect(m.ok).toHaveBeenCalled();
  });

  it("estabelecimento sem permissão de escrita: ficar com o valor diz o motivo", async () => {
    m.decisao = { data: null, error: { message: "shop_is_read_only" } };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    fireEvent.click(await screen.findByRole("button", { name: /Ficar com o valor de Ana/ }));
    await waitFor(() => expect(m.erro).toHaveBeenCalledWith(expect.stringContaining("plano")));
  });

  it("a gerência vê o aviso e quem procurar, sem botão que o servidor recusaria", async () => {
    m.falhas = { data: [falha({ pode_devolver: false })], error: null };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect(await screen.findByText(/Só a pessoa responsável pelo estabelecimento/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("o profissional saiu e o horário caiu: só dá para devolver, e a tela diz por quê", async () => {
    m.falhas = { data: [falha({ precisa_voltar: true, fora_do_livro_cents: 2000 })], error: null };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect(await screen.findByText(/O cliente não cancelou este horário/)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Estornar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ficar com o valor/ })).toBeNull();
    expect(screen.queryByText(/se ficar com o valor/)).toBeNull();
  });

  it("contestação aberta: explica por que não dá para decidir agora, sem botão", async () => {
    m.falhas = { data: [falha({ contestacao: "aberta" })], error: null };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect(await screen.findByText(/o cliente contestou este pagamento no banco/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("contestação perdida: o banco já devolveu, então só resta ficar com o valor", async () => {
    m.falhas = { data: [falha({ contestacao: "perdida" })], error: null };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect(await screen.findByText(/O banco já devolveu este valor ao cliente/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Ficar com o valor de Ana/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Estornar" })).toBeNull();
  });

  it("nenhuma: nada na tela. Leitura que falha nunca parece 'nenhuma'", async () => {
    m.falhas = { data: null, error: { message: "caiu" } };
    render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não foi possível conferir se alguma devolução falhou.",
    );
    m.falhas = { data: [], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("trocou de loja: a falha da anterior não aparece na nova", async () => {
    const { rerender } = render(<DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />);
    await screen.findByText(/20,00 de Ana/);
    m.falhas = { data: [], error: null };
    rerender(<DevolucoesQueFalharam shopId="loja-b" fuso="America/Sao_Paulo" />);
    expect(screen.queryByText(/20,00 de Ana/)).toBeNull();
    await waitFor(() =>
      expect(m.rpcs).toContainEqual(["brizu_devolucoes_que_falharam", { _shop_id: "loja-b" }]),
    );
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;

it.each(PESSOAS)("o aviso usa a palavra do ramo (%s)", async (ramo, pessoa) => {
  m.falhas = { data: [falha({ precisa_voltar: true })], error: null };
  render(
    <RamosDaTelaProvider value={[ramo]}>
      <DevolucoesQueFalharam shopId="loja-a" fuso="America/Sao_Paulo" />
    </RamosDaTelaProvider>,
  );
  expect(
    await screen.findByText(
      `O ${pessoa} não cancelou este horário: o valor precisa ser devolvido.`,
    ),
  ).toBeTruthy();
});
