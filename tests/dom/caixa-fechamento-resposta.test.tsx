import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fechar caixa em /admin/caixa (PLANO-BRIZU 2.3i): a RPC fecha e SÓ ENTÃO responde.
//  - erro (inclusive promessa rejeitada por falha de rede): a resposta pode ter
//    se perdido DEPOIS do fechamento -> relê a lista, nunca deixa a sessão
//    aparecendo aberta para fechar de novo;
//  - ok sem os valores: fechado com aviso, nunca "diferença R$ 0,00";
//  - recusas: mensagem em português (a mesma leitura do Financeiro).

type Resposta = { data: unknown; error: unknown } | "rejeita";
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  sessoes: [] as Array<Record<string, unknown>>,
  resposta: null as unknown,
  leiturasDeSessoes: 0,
  falharReleitura: false,
  // forma da leitura inicial da lista
  leitura: "ok" as
    | "ok"
    | "sessoes_nulas"
    | "sessoes_objeto"
    | "movimentos_erro"
    | "movimentos_nulos",
  sucesso: vi.fn(),
  aviso: vi.fn(),
  erro: vi.fn(),
  loja: { id: "shop-a", timezone: "America/Sao_Paulo" },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, warning: mocks.aviso },
}));
vi.mock("@/components/gorjetas/gorjetas-no-caixa", () => ({ GorjetasNoCaixa: () => null }));
vi.mock("@/components/adiantamentos/adiantamentos-no-caixa", () => ({
  AdiantamentosNoCaixa: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string) => {
      // o esperado vem do servidor, na resposta da contagem: 10000 centavos, o mesmo da abertura sem movimento
      if (nome === "brizu_contar_caixa")
        return Promise.resolve({ data: { ok: true, esperado_cents: 10000 }, error: null });
      if (nome === "brizu_turnos_do_caixa")
        return Promise.resolve({ data: { gestao: true, turnos: [], dias: [] }, error: null });
      const r = mocks.resposta as Resposta;
      return r === "rejeita" ? Promise.reject(new Error("tempo esgotado")) : Promise.resolve(r);
    },
    from: (tabela: string) => {
      const resposta = () => {
        if (tabela === "cash_register_sessions") {
          mocks.leiturasDeSessoes += 1;
          // a partir da 2ª leitura (a releitura depois do fechamento), pode falhar
          if (mocks.falharReleitura && mocks.leiturasDeSessoes > 1)
            return { data: null, error: { message: "sem conexão" } };
          if (mocks.leitura === "sessoes_nulas") return { data: null, error: null };
          if (mocks.leitura === "sessoes_objeto") return { data: {}, error: null };
          return { data: mocks.sessoes, error: null };
        }
        if (tabela === "cash_movements") {
          if (mocks.leitura === "movimentos_erro")
            return { data: null, error: { message: "sem conexão" } };
          if (mocks.leitura === "movimentos_nulos") return { data: null, error: null };
        }
        return { data: [], error: null };
      };
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        in: () => consulta,
        order: () => consulta,
        limit: () => Promise.resolve(resposta()),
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

beforeEach(() => {
  mocks.sessoes = [ABERTA];
  mocks.leiturasDeSessoes = 0;
  mocks.falharReleitura = false;
  mocks.leitura = "ok";
  mocks.sucesso.mockReset();
  mocks.aviso.mockReset();
  mocks.erro.mockReset();
});
afterEach(cleanup);

async function fechar(resposta: Resposta) {
  mocks.resposta = resposta;
  const C = mocks.componente!;
  render(<C />);
  fireEvent.click(await screen.findByRole("button", { name: /fechar caixa/i }));
  const campo = (await screen.findByLabelText("Valor conferido (R$)")) as HTMLInputElement;
  fireEvent.change(campo, { target: { value: "100,00" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
  });
  const antes = mocks.leiturasDeSessoes;
  const botoes = screen.getAllByRole("button", { name: /fechar caixa/i });
  await act(async () => {
    fireEvent.click(botoes[botoes.length - 1]!);
  });
  return antes;
}

describe("Caixa: leitura da lista que não confirma nada", () => {
  it.each([
    ["sessões nulas sem erro", "sessoes_nulas"],
    ["sessões em formato errado", "sessoes_objeto"],
    ["movimentos com erro", "movimentos_erro"],
    ["movimentos nulos sem erro", "movimentos_nulos"],
  ] as const)(
    "%s: aviso com Tentar de novo, sem 'Nenhuma sessão' nem 'Abrir caixa'",
    async (_caso, leitura) => {
      mocks.leitura = leitura;
      const C = mocks.componente!;
      render(<C />);
      expect(
        await screen.findByText(/não foi possível conferir as sessões de caixa/i),
      ).toBeTruthy();
      expect(screen.queryByText("Nenhuma sessão registrada ainda.")).toBeNull();
      expect(screen.queryByRole("button", { name: /abrir caixa/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /fechar caixa/i })).toBeNull();

      mocks.leitura = "ok";
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
      });
      expect(await screen.findByRole("button", { name: /fechar caixa/i })).toBeTruthy();
    },
  );
});

describe("Caixa: resposta do fechamento", () => {
  it("resposta completa: sucesso e a lista é relida", async () => {
    const antes = await fechar({
      data: { ok: true, expected_cents: 10000, difference_cents: 0, reason: null },
      error: null,
    });
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Caixa fechado"));
    await waitFor(() => expect(mocks.leiturasDeSessoes).toBeGreaterThan(antes));
  });

  it("banco com esperado diferente da prévia: mostra a diferença DO BANCO", async () => {
    await fechar({
      data: { ok: true, expected_cents: 12000, difference_cents: -2000, reason: null },
      error: null,
    });
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    const texto = String(mocks.sucesso.mock.calls[0]![0]).replace(/\s/g, " ");
    expect(texto).toMatch(/Esperado conferido no fechamento: R\$ 120,00/);
    expect(texto).toMatch(/diferença -R\$ 20,00/);
  });

  it.each([
    ["sem a diferença", { ok: true, expected_cents: 12000, reason: null }],
    ["sem o esperado", { ok: true, difference_cents: 0, reason: null }],
    ["sem os dois", { ok: true, reason: null }],
  ])("ok %s: fechado com aviso, nunca 'diferença R$ 0,00'", async (_caso, linha) => {
    const antes = await fechar({ data: linha, error: null });
    await waitFor(() => expect(mocks.aviso).toHaveBeenCalled());
    expect(String(mocks.aviso.mock.calls[0]![0])).toMatch(/Caixa fechado/);
    expect(mocks.sucesso).not.toHaveBeenCalled();
    expect(mocks.erro).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.leiturasDeSessoes).toBeGreaterThan(antes));
  });

  it("erro da RPC: avisa e RELÊ a lista (a resposta pode ter se perdido depois do fechamento)", async () => {
    const antes = await fechar({ data: null, error: { message: "Falha na conexão." } });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls[0]![0])).toMatch(/confira se o caixa já foi fechado/);
    await waitFor(() => expect(mocks.leiturasDeSessoes).toBeGreaterThan(antes));
  });

  it("falha de rede (promessa rejeitada): avisa e relê a lista", async () => {
    const antes = await fechar("rejeita");
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls[0]![0])).toMatch(/tempo esgotado/);
    await waitFor(() => expect(mocks.leiturasDeSessoes).toBeGreaterThan(antes));
  });

  it.each([
    [
      "já fechado",
      { ok: false, reason: "session_already_closed" },
      "Este caixa já tinha sido fechado.",
    ],
    ["não encontrado", { ok: false, reason: "session_not_found" }, "Caixa não encontrado."],
    ["resposta ilegível", null, "Não foi possível fechar o caixa."],
  ])("recusa '%s': mensagem e relê a lista (estado incerto)", async (_caso, dado, mensagem) => {
    const antes = await fechar({ data: dado, error: null });
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(`${mensagem} A lista será relida.`),
    );
    await waitFor(() => expect(mocks.leiturasDeSessoes).toBeGreaterThan(antes));
  });

  it("erro no fechamento E a releitura falha: aviso, sem lista vazia nem 'Abrir caixa'", async () => {
    mocks.falharReleitura = true;
    await fechar({ data: null, error: { message: "Falha na conexão." } });
    expect(await screen.findByText(/não foi possível conferir as sessões de caixa/i)).toBeTruthy();
    expect(screen.queryByText("Nenhuma sessão registrada ainda.")).toBeNull();
    expect(screen.queryByRole("button", { name: /abrir caixa/i })).toBeNull();

    // tentar de novo com a leitura boa: a lista volta
    mocks.falharReleitura = false;
    mocks.leiturasDeSessoes = 0;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByRole("button", { name: /fechar caixa/i })).toBeTruthy();
    expect(screen.queryByText(/não foi possível conferir as sessões de caixa/i)).toBeNull();
  });

  it("recusa de observação longa: mensagem, sem fechar nem reler", async () => {
    const antes = await fechar({ data: { ok: false, reason: "notes_too_long" }, error: null });
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("As observações passam de 500 caracteres."),
    );
    expect(mocks.leiturasDeSessoes).toBe(antes);
  });
});
