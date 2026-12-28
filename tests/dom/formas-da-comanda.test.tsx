import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// As formas de pagamento da comanda fechada e "Corrigir a forma" (migração 20261124003465): até quando vem do banco.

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

const { FormasDaComanda } = await import("@/components/comandas/formas-da-comanda");

const le = (r: Record<string, unknown> = {}): Resposta => ({
  data: {
    pode_devolver: false,
    saldo_cents: null,
    devolucoes: [],
    formas: [
      { forma: "cash", valor_cents: 6000, resta_cents: null },
      { forma: "pix", valor_cents: 4000, resta_cents: null },
    ],
    nao_corrige: null,
    correcoes: null,
    ...r,
  },
  error: null,
});
const aoMudar = vi.fn();
function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <FormasDaComanda
        shopId="loja"
        comandaId="c1"
        fuso="America/Sao_Paulo"
        acesso="eu:reception"
        aoMudar={aoMudar}
      />
    </QueryClientProvider>,
  );
}
const corrigir = () => mocks.rpcs.filter((r) => r.nome === "brizu_corrigir_formas");

beforeEach(() => {
  mocks.rpcs = [];
  mocks.sucesso.mockReset();
  aoMudar.mockReset();
  mocks.respostas = { brizu_devolucoes_da_comanda: le() };
});

describe("formas da comanda fechada", () => {
  it("mostra quanto entrou por cada forma", async () => {
    renderizar();
    const lista = await screen.findByRole("list", { name: "Recebido no local" });
    expect(lista).toHaveTextContent(/Dinheiro\s*R\$\s60,00/);
    expect(lista).toHaveTextContent(/PIX\s*R\$\s40,00/);
  });

  it("o dinheiro que ficou fora do caixa segue marcado na comanda", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ fora_do_caixa: true });
    renderizar();
    expect(
      await screen.findByText("O dinheiro desta comanda não entrou na conferência do caixa."),
    ).toBeTruthy();
  });

  it("dentro do caixa, ou com o banco de antes: sem a marca", async () => {
    renderizar();
    await screen.findByRole("list", { name: "Recebido no local" });
    expect(screen.queryByText(/não entrou na conferência do caixa/)).toBeNull();
  });

  it("troca só a forma, mantendo o total, e a tela relê", async () => {
    mocks.respostas.brizu_corrigir_formas = { data: { ok: true }, error: null };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Corrigir a forma" }));
    const janela = await screen.findByRole("dialog");
    expect(janela).toHaveTextContent(/continua R\$\s100,00/);
    expect(screen.getByLabelText("Valor da forma 1 (R$)")).toHaveValue("60,00");
    fireEvent.click(screen.getByRole("button", { name: "Tirar a forma 2" }));
    fireEvent.change(screen.getByLabelText("Valor da forma 1 (R$)"), {
      target: { value: "99,00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar a forma" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Falta distribuir R\$\s1,00/);
    expect(corrigir()).toHaveLength(0);
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "pix" } });
    fireEvent.change(screen.getByLabelText("Valor da forma 1 (R$)"), {
      target: { value: "100,00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar a forma" }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledTimes(1));
    expect(corrigir()[0].args).toEqual({ _comanda_id: "c1", _formas: { pix: 10000 } });
    expect(aoMudar).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("o caixa fechou nesse meio-tempo: diz por quê, e não muda", async () => {
    mocks.respostas.brizu_corrigir_formas = {
      data: { ok: false, code: "CAIXA_FECHADO" },
      error: null,
    };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Corrigir a forma" }));
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "debit" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar a forma" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("O caixa desta venda já fechou");
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it.each([
    ["CAIXA_FECHADO", "O caixa desta venda já fechou"],
    ["OUTRO_DIA", "Só é possível corrigir a forma no dia da venda"],
    ["TEM_DEVOLUCAO", "Desfaça a devolução"],
    ["TUDO_ONLINE", "paga toda pela internet"],
  ])("%s: sem botão, com o motivo", async (nao_corrige, motivo) => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ nao_corrige });
    renderizar();
    expect(await screen.findByText(new RegExp(motivo))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Corrigir a forma" })).toBeNull();
  });

  it("a dona vê quem corrigiu, quando, e o que era antes", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({
      correcoes: [
        {
          antes: { cash: 10000 },
          depois: { cash: 6000, pix: 4000 },
          feita_em: "2026-12-25T17:30:00Z",
          feita_por: "Rita Prova",
        },
      ],
    });
    renderizar();
    const lista = await screen.findByRole("list", { name: "Correções da forma" });
    expect(lista).toHaveTextContent("Rita Prova");
    expect(lista).toHaveTextContent("14:30");
    expect(lista).toHaveTextContent(/Antes: Dinheiro R\$\s100,00/);
  });

  it("tudo online ou sem cobrança: não mostra nada", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ formas: [], nao_corrige: "TUDO_ONLINE" });
    renderizar();
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    expect(screen.queryByText(/forma/i)).toBeNull();
  });
});
