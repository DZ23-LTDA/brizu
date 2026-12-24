import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Caixa: o fechamento é contagem às cegas (o esperado só aparece depois de digitar) e a
// aba "Sessão de Caixa" do Financeiro é um atalho para /admin/caixa. A prévia do esperado vem
// do SERVIDOR (brizu_previa_do_caixa, R59 item 14): a tela não lê lançamentos nem soma nada.
const mocks = vi.hoisted(() => ({
  segurarPrevia: false,
  derrubarPrevia: false,
  // o que o servidor devolve como esperado (17000 ≠ abertura 10000: prova que a tela mostra o
  // número do servidor, e não uma conta feita no navegador)
  previa: 17000 as unknown,
  erroDaPrevia: null as null | { message: string },
  pedidosDePrevia: [] as unknown[],
  // outras RPCs (o fechamento): nenhuma antes de confirmar
  rpcs: 0,
  tabelasLidas: [] as string[],
}));

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => [],
  Outlet: () => null,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
const LOJA = vi.hoisted(() => ({ id: "shop-a" }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: LOJA, shopId: LOJA.id, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      mocks.tabelasLidas.push(tabela);
      const resposta = () => ({
        data:
          tabela === "cash_register_sessions"
            ? [
                {
                  id: "s1",
                  status: "open",
                  opening_amount_cents: 10000,
                  opened_at: "2026-12-02T12:00:00Z",
                  closed_at: null,
                  notes: null,
                },
              ]
            : [],
        error: null,
      });
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "in", "gte", "eq"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
        Promise.resolve(resposta()).then(ok, falha);
      return q;
    },
    rpc: (nome: string, args: unknown) => {
      if (nome === "brizu_previa_do_caixa") {
        mocks.pedidosDePrevia.push(args);
        if (mocks.segurarPrevia) return new Promise(() => {});
        if (mocks.derrubarPrevia) return Promise.reject(new Error("rede"));
        return Promise.resolve({ data: mocks.previa, error: mocks.erroDaPrevia });
      }
      mocks.rpcs += 1;
      return Promise.resolve({ data: [], error: null });
    },
  },
}));

const { Route: Caixa } = await import("@/routes/_authenticated/admin/caixa");
const { Route: Financeiro } = await import("@/routes/_authenticated/admin/financeiro");

beforeEach(() => {
  mocks.segurarPrevia = false;
  mocks.derrubarPrevia = false;
  mocks.previa = 17000;
  mocks.erroDaPrevia = null;
  mocks.pedidosDePrevia = [];
  mocks.rpcs = 0;
  mocks.tabelasLidas = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function abrirFechamento() {
  const Tela = Caixa.options.component as ComponentType;
  render(<Tela />);
  fireEvent.click(await screen.findByRole("button", { name: /fechar caixa/i }));
  const campo = (await screen.findByLabelText("Valor conferido (R$)")) as HTMLInputElement;
  await act(async () => {});
  return campo;
}
const confirmar = () =>
  screen.getAllByRole("button", { name: /fechar caixa/i }).at(-1) as HTMLButtonElement;
const conferir = () => screen.getByRole("button", { name: "Conferir" }) as HTMLButtonElement;
const digitar = (campo: HTMLInputElement, valor: string) =>
  fireEvent.change(campo, { target: { value: valor } });
const contarE = async (campo: HTMLInputElement, valor: string) => {
  digitar(campo, valor);
  await act(async () => {
    fireEvent.click(conferir());
  });
};
const texto = () => screen.getByRole("dialog").textContent!.replace(/\u00a0/g, " ");

/** Sem a prévia do servidor, nenhum esperado nem diferença: só a ressalva. */
function semConta() {
  const texto = screen.getByRole("dialog").textContent!;
  expect(texto).toContain("Não foi possível conferir o esperado agora");
  expect(texto).not.toContain("Esperado em caixa");
  expect(texto).toContain("Diferença: —");
}

describe("fechamento do caixa às cegas", () => {
  it("antes de digitar: campo vazio, sem esperado, sem conferir e sem fechar", async () => {
    const campo = await abrirFechamento();
    expect(campo.value).toBe("");
    expect(texto()).not.toContain("Esperado em caixa");
    expect(texto()).not.toContain("100,00");
    expect(texto()).toContain("Diferença: —");
    expect(conferir().disabled).toBe(true);
    expect(confirmar().disabled).toBe(true);
  });

  it("digitado mas não conferido: ainda sem esperado nem diferença, e Fechar travado", async () => {
    const campo = await abrirFechamento();
    digitar(campo, "90,00");
    expect(texto()).not.toContain("Esperado em caixa");
    expect(texto()).toContain("Diferença: —");
    expect(conferir().disabled).toBe(false);
    expect(confirmar().disabled).toBe(true);
    expect(mocks.rpcs).toBe(0);
  });

  it("conferido: o valor trava, aparecem esperado e diferença, e Fechar libera", async () => {
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    expect(campo.readOnly).toBe(true);
    // o esperado é o do servidor (R$ 170,00), não a abertura somada no navegador (R$ 100,00)
    expect(texto()).toContain("Esperado em caixa: R$ 170,00");
    expect(texto()).toContain("-R$ 80,00");
    expect(confirmar().disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Conferir" })).toBeNull();
    expect(mocks.rpcs).toBe(0);
  });

  it("a prévia é pedida ao servidor pela sessão, e o diálogo não lê lançamentos nem movimentos", async () => {
    const Tela = Caixa.options.component as ComponentType;
    render(<Tela />);
    // a lista do caixa lê as próprias tabelas; o que conta é o que o DIÁLOGO lê
    const botao = await screen.findByRole("button", { name: /fechar caixa/i });
    const antes = mocks.tabelasLidas.length;
    fireEvent.click(botao);
    const campo = (await screen.findByLabelText("Valor conferido (R$)")) as HTMLInputElement;
    await act(async () => {});
    await contarE(campo, "90,00");
    expect(mocks.pedidosDePrevia).toEqual([{ _session_id: "s1" }]);
    expect(mocks.tabelasLidas.slice(antes)).toEqual([]);
    // e os lançamentos financeiros (só da dona) não são lidos pela tela em momento nenhum
    expect(mocks.tabelasLidas).not.toContain("finance_entries");
  });

  it("contar de novo: apaga o valor e esconde tudo", async () => {
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    fireEvent.click(screen.getByRole("button", { name: "Contar de novo" }));
    expect(campo.value).toBe("");
    expect(campo.readOnly).toBe(false);
    expect(texto()).not.toContain("Esperado em caixa");
    expect(texto()).toContain("Diferença: —");
    expect(confirmar().disabled).toBe(true);
  });

  it("com os lançamentos ainda sendo lidos, não dá para conferir nem fechar", async () => {
    mocks.segurarPrevia = true;
    const campo = await abrirFechamento();
    digitar(campo, "90,00");
    expect(texto()).not.toContain("Esperado em caixa");
    expect(conferir().disabled).toBe(true);
    expect(confirmar().disabled).toBe(true);
  });

  it("o cartão do caixa aberto não mostra o saldo estimado", async () => {
    const Tela = Caixa.options.component as ComponentType;
    render(<Tela />);
    await screen.findByRole("button", { name: /fechar caixa/i });
    expect(screen.queryByText("Saldo estimado")).toBeNull();
    expect(screen.getByText("Abertura")).toBeTruthy();
  });
});

describe("prévia do servidor que não responde ou recusa", () => {
  it("passado o prazo, avisa que não conferiu, não mostra conta parcial e deixa fechar", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.segurarPrevia = true;
    const campo = await abrirFechamento();
    digitar(campo, "90,00");
    expect(texto()).toContain("Conferindo os lançamentos");
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    await contarE(campo, "90,00");
    semConta();
    expect(confirmar().disabled).toBe(false);
  });

  it("falha de rede na leitura: o mesmo aviso, sem número inventado", async () => {
    mocks.derrubarPrevia = true;
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    semConta();
    expect(confirmar().disabled).toBe(false);
  });

  it.each([
    ["recusa do servidor (sem permissão)", null, { message: "cash_session_preview_forbidden" }],
    ["sessão que o servidor não achou (null)", null, null],
    ["resposta que não é número", "170", null],
  ])("%s: o mesmo aviso, sem número inventado", async (_caso, previa, erro) => {
    mocks.previa = previa;
    mocks.erroDaPrevia = erro;
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    semConta();
    expect(confirmar().disabled).toBe(false);
  });
});

describe("Financeiro: aba Sessão de Caixa", () => {
  it("é um atalho para /admin/caixa, sem abrir nem fechar caixa ali", () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Tela = Financeiro.options.component as ComponentType;
    render(
      <QueryClientProvider client={cliente}>
        <Tela />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("link", { name: "Sessão de Caixa" }).getAttribute("href")).toBe(
      "/admin/caixa",
    );
    expect(screen.queryByLabelText("Valor abertura (R$)")).toBeNull();
    expect(screen.queryByRole("button", { name: /fechar caixa/i })).toBeNull();
  });
});
