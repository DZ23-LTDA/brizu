import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// O pagamento do pacote vendido e "Corrigir a forma" (migração 20261124003494): até quando vem do banco.

type Resposta = { data: unknown; error: null | { code?: string; message: string } };
const mocks = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  respostas: {} as Record<string, unknown>,
  sucesso: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.rpcs.push({ nome, args });
      return Promise.resolve(mocks.respostas[nome]);
    },
  },
}));
// Select do Radix vira <select> nativo (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  const itens = (filhos: ReactNode): ReactElement[] =>
    Children.toArray(filhos).flatMap((f) => {
      if (!isValidElement<{ value?: string; children?: ReactNode }>(f)) return [];
      return f.props.value !== undefined
        ? [
            <option key={f.props.value} value={f.props.value}>
              {f.props.children}
            </option>,
          ]
        : itens(f.props.children);
    });
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: (p: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
      <select value={p.value} onChange={(e) => p.onValueChange(e.target.value)}>
        <option value="">Selecionar…</option>
        {itens(p.children)}
      </select>
    ),
    SelectContent: Passa,
    SelectItem: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});

const { PagamentoDoPacote } = await import("@/components/pacotes/pagamento-do-pacote");

const le = (r: Record<string, unknown> = {}): Resposta => ({
  data: {
    formas: [
      { forma: "cash", valor_cents: 5000 },
      { forma: "pix", valor_cents: 15000 },
    ],
    nao_corrige: null,
    correcoes: [],
    ...r,
  },
  error: null,
});
const abrir = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <PagamentoDoPacote
        pacote={{ id: "pac-1", nome: "10 cortes", cliente: "Ana", cancelado: false }}
        fuso="America/Sao_Paulo"
        onFechar={vi.fn()}
        aoMudar={vi.fn()}
      />
    </QueryClientProvider>,
  );
const corrigir = async (valores: [string, string]) => {
  fireEvent.click(await screen.findByRole("button", { name: "Corrigir a forma" }));
  valores.forEach((v, i) =>
    fireEvent.change(screen.getByLabelText(`Valor da forma ${i + 1} (R$)`), {
      target: { value: v },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Salvar a forma" }));
};
const pedidos = () => mocks.rpcs.filter((r) => r.nome === "brizu_corrigir_formas_do_pacote");

beforeEach(() => {
  mocks.rpcs = [];
  mocks.sucesso.mockReset();
  mocks.respostas = {
    brizu_pagamento_do_pacote: le(),
    // devolver tem a prova em devolver-o-pacote.test.tsx
    brizu_devolucoes_do_pacote: {
      data: { pode_devolver: false, conta: null, horarios: [], devolucoes: [] },
      error: null,
    },
    brizu_corrigir_formas_do_pacote: { data: { ok: true }, error: null },
  };
});

describe("Pagamento do pacote", () => {
  it("mostra cada forma e corrige com o mesmo total", async () => {
    abrir();
    const lista = await screen.findByRole("list", { name: "Recebido no local" });
    expect(lista.textContent).toMatch(/Dinheiro.*50,00.*PIX.*150,00/);
    await corrigir(["80,00", "120,00"]);
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledTimes(1));
    expect(pedidos()[0]!.args).toEqual({
      _client_package_id: "pac-1",
      _formas: { cash: 8000, pix: 12000 },
    });
    // relê o banco depois de corrigir
    await waitFor(() =>
      expect(mocks.rpcs.filter((r) => r.nome === "brizu_pagamento_do_pacote")).toHaveLength(2),
    );
  });

  it("soma diferente do total não sai da tela", async () => {
    abrir();
    await corrigir(["80,00", "110,00"]);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Falta distribuir/);
    expect(pedidos()).toHaveLength(0);
  });

  it.each([
    ["CAIXA_FECHADO", /caixa desta venda já fechou/],
    ["OUTRO_DIA", /no dia da venda/],
    ["TEM_DEVOLUCAO", /devolução/],
  ])("%s: diz por que e não oferece corrigir", async (codigo, frase) => {
    mocks.respostas.brizu_pagamento_do_pacote = le({ nao_corrige: codigo });
    abrir();
    expect(await screen.findByText(frase)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Corrigir a forma" })).toBeNull();
  });

  it("dinheiro sem o caixa da venda aberto: o banco recusa e a tela diz o que fazer", async () => {
    mocks.respostas.brizu_corrigir_formas_do_pacote = {
      data: { ok: false, code: "SEM_CAIXA_DA_VENDA" },
      error: null,
    };
    abrir();
    await corrigir(["80,00", "120,00"]);
    expect((await screen.findByRole("alert")).textContent).toMatch(/aberto desde a hora da venda/);
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("falhou a leitura: avisa e oferece tentar de novo", async () => {
    mocks.respostas.brizu_pagamento_do_pacote = { data: null, error: { message: "rede" } };
    abrir();
    expect(await screen.findByText("Não foi possível ler o pagamento.")).toBeTruthy();
    mocks.respostas.brizu_pagamento_do_pacote = le();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("list", { name: "Recebido no local" })).toBeTruthy();
  });

  it("mostra quem corrigiu, quando o banco conta", async () => {
    mocks.respostas.brizu_pagamento_do_pacote = le({
      correcoes: [
        {
          antes: { pix: 20000 },
          depois: { cash: 5000, pix: 15000 },
          feita_em: "2026-12-27T15:00:00Z",
          feita_por: "Bia",
        },
      ],
    });
    abrir();
    expect(await screen.findByText(/Corrigida por Bia/)).toBeTruthy();
  });
});
