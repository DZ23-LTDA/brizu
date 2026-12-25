import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Caixa: abertura, movimentação e fechamento leem o valor só com inteiros. Antes os campos
// eram type="number": no navegador pt-BR, "1.234,56" chegava como "1.23456" e o caixa
// abria/fechava com R$ 1,23.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  sessoes: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<{ tabela: string; linha: Record<string, unknown> }>,
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  erro: vi.fn(),
  loja: { id: "shop-a" } as { id: string; timezone?: string },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  // objeto ESTÁVEL, como o do hook real: um novo a cada render reexecutaria o reload sem fim
  useActiveShop: () => ({ shop: mocks.loja, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: mocks.erro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.rpcs.push({ nome, args });
      // a prévia do esperado vem do servidor (brizu_previa_do_caixa): um número de centavos
      if (nome === "brizu_previa_do_caixa") return Promise.resolve({ data: 10000, error: null });
      return Promise.resolve({
        data: { ok: true, expected_cents: 10000, difference_cents: 0, reason: null },
        error: null,
      });
    },
    from: (tabela: string) => {
      const resposta = () =>
        tabela === "cash_register_sessions"
          ? { data: mocks.sessoes, error: null }
          : { data: [], error: null };
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        in: () => consulta,
        order: () => consulta,
        limit: () => Promise.resolve(resposta()),
        insert: (linha: Record<string, unknown>) => {
          mocks.inserts.push({ tabela, linha });
          return Promise.resolve({ data: null, error: null });
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(resposta()).then(ok),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/caixa");

const ABERTA = {
  id: "sessao-1",
  status: "open",
  opened_at: "2026-12-02T12:00:00Z",
  closed_at: null,
  opening_amount_cents: 10000,
  closing_amount_cents: null,
  expected_amount_cents: null,
  difference_cents: null,
  notes: null,
};

/** Só as chamadas que FECHAM o caixa (a prévia é leitura). */
const fechamentos = () => mocks.rpcs.filter((r) => r.nome === "dz23_close_cash_session");

beforeEach(() => {
  mocks.loja = { id: "shop-a" };
  mocks.sessoes = [];
  mocks.inserts = [];
  mocks.rpcs = [];
  mocks.erro.mockReset();
});
afterEach(cleanup);

const Tela = () => {
  const C = mocks.componente!;
  return <C />;
};

describe("Caixa: dinheiro digitado", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234.56", 123456],
    ["R$ 1.234,56", 123456],
  ])("abrir com %j grava %d centavos (campo de texto)", async (digitado, centavos) => {
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /abrir caixa/i }));
    const campo = await screen.findByLabelText("Valor de abertura (R$)");
    expect(campo.getAttribute("type")).toBe("text");
    fireEvent.change(campo, { target: { value: digitado } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    });
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]).toMatchObject({
      tabela: "cash_register_sessions",
      linha: { opening_amount_cents: centavos },
    });
  });

  it("abertura ambígua ('1,234') trava o botão, explica e não grava", async () => {
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /abrir caixa/i }));
    fireEvent.change(await screen.findByLabelText("Valor de abertura (R$)"), {
      target: { value: "1,234" },
    });
    expect(screen.getByText(/use o formato 1\.234,56/i)).toBeTruthy();
    const abrir = screen.getByRole("button", { name: "Abrir" }) as HTMLButtonElement;
    expect(abrir.disabled).toBe(true);
    fireEvent.click(abrir);
    expect(mocks.inserts).toHaveLength(0);
  });

  it("abertura começa VAZIA: clicar sem digitar não grava; '0,00' escrito abre", async () => {
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /abrir caixa/i }));
    const campo = (await screen.findByLabelText("Valor de abertura (R$)")) as HTMLInputElement;
    expect(campo.value).toBe("");
    expect(screen.getByText(/0,00 se abre sem troco/)).toBeTruthy();
    const abrir = screen.getByRole("button", { name: "Abrir" }) as HTMLButtonElement;
    expect(abrir.disabled).toBe(true);
    fireEvent.click(abrir);
    expect(mocks.inserts).toHaveLength(0);
    fireEvent.change(campo, { target: { value: "0,00" } });
    expect(abrir.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(abrir);
    });
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]!.linha).toMatchObject({ opening_amount_cents: 0 });
  });

  it("sangria de '1.234,56' grava 123456 centavos; '1,234' não grava", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /movimentação/i }));
    const valor = await screen.findByLabelText("Valor (R$)");
    fireEvent.change(valor, { target: { value: "1,234" } });
    const registrar = screen.getByRole("button", { name: "Registrar" }) as HTMLButtonElement;
    expect(registrar.disabled).toBe(true);
    fireEvent.change(valor, { target: { value: "1.234,56" } });
    expect(registrar.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(registrar);
    });
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]).toMatchObject({
      tabela: "cash_movements",
      linha: { amount_cents: 123456, kind: "sangria" },
    });
  });

  it("fechamento: o campo vem vazio; '1.234,56' vai à RPC como 123456", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /fechar caixa/i }));
    const campo = (await screen.findByLabelText("Valor conferido (R$)")) as HTMLInputElement;
    expect(campo.value).toBe("");
    fireEvent.change(campo, { target: { value: "1.234,56" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    });
    const botoes = screen.getAllByRole("button", { name: /fechar caixa/i });
    await act(async () => {
      fireEvent.click(botoes[botoes.length - 1]!);
    });
    await waitFor(() => expect(fechamentos()).toHaveLength(1));
    expect(fechamentos()[0]).toMatchObject({
      nome: "dz23_close_cash_session",
      args: { _closing_amount_cents: 123456 },
    });
    // a única outra chamada é a leitura da prévia, uma vez, ao abrir o diálogo
    expect(mocks.rpcs.map((r) => r.nome)).toEqual([
      "brizu_previa_do_caixa",
      "dz23_close_cash_session",
    ]);
  });

  it("fechamento ilegível: diferença '—', sem Conferir nem Fechar, e nada vai à RPC de fechar", async () => {
    mocks.sessoes = [ABERTA];
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /fechar caixa/i }));
    const campo = (await screen.findByLabelText("Valor conferido (R$)")) as HTMLInputElement;
    fireEvent.change(campo, { target: { value: "12abc" } });
    expect(screen.getByText("—")).toBeTruthy();
    const botoes = screen.getAllByRole("button", { name: /fechar caixa/i });
    const confirmar = botoes[botoes.length - 1] as HTMLButtonElement;
    expect(confirmar.disabled).toBe(true);
    fireEvent.click(confirmar);
    // o fechar não sai; a prévia (só leitura, escondida até Conferir) foi lida ao abrir, antes
    // de digitar, e o valor ilegível não pede outra leitura
    expect(fechamentos()).toHaveLength(0);
    expect(mocks.rpcs.map((r) => r.nome)).toEqual(["brizu_previa_do_caixa"]);
  });
});

describe("Caixa: abertura e fechamento no relógio da loja", () => {
  it("loja de Manaus: aberto às 23:30 de lá (00:30 em Brasília) fica no dia de lá", async () => {
    mocks.loja = { id: "loja-m", timezone: "America/Manaus" };
    mocks.sessoes = [
      {
        ...ABERTA,
        status: "closed",
        opened_at: "2026-12-03T03:30:00Z",
        closed_at: "2026-12-03T05:15:00Z",
      },
    ];
    render(<Tela />);
    expect(await screen.findByText("02/12/2026, 23:30 até 03/12/2026, 01:15")).toBeTruthy();
  });
});
