import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Caixa: o fechamento é contagem às cegas (o esperado só aparece depois de digitar) e a
// aba "Abrir e fechar caixa" do Financeiro é um atalho para /admin/caixa. A prévia do esperado vem
// do SERVIDOR, em resposta à contagem (brizu_contar_caixa, 20261124003539): a tela não o pede antes, não lê
// lançamentos nem soma nada.
const mocks = vi.hoisted(() => ({
  segurarPrevia: false,
  derrubarPrevia: false,
  // o que o servidor devolve como esperado (17000 ≠ abertura 10000: prova que a tela mostra o
  // número do servidor, e não uma conta feita no navegador)
  previa: 17000 as unknown,
  erroDaPrevia: null as null | { message: string; code?: string },
  // o erro da promessa rejeitada (falha de rede)
  erroDeRede: new Error("rede") as Error,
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
const LOJA = vi.hoisted(() => ({ id: "shop-a", timezone: "America/Sao_Paulo" }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: LOJA, shopId: LOJA.id, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
vi.mock("@/components/gorjetas/gorjetas-no-caixa", () => ({ GorjetasNoCaixa: () => null }));
vi.mock("@/components/adiantamentos/adiantamentos-no-caixa", () => ({
  AdiantamentosNoCaixa: () => null,
}));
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
      if (nome === "brizu_turnos_do_caixa")
        return Promise.resolve({ data: { gestao: true, turnos: [], dias: [] }, error: null });
      if (nome === "brizu_contar_caixa") {
        mocks.pedidosDePrevia.push(args);
        if (mocks.segurarPrevia) return new Promise(() => {});
        if (mocks.derrubarPrevia) return Promise.reject(mocks.erroDeRede);
        // uma promessa em "previa" faz a resposta chegar quando o teste mandar
        if (mocks.previa instanceof Promise)
          return mocks.previa.then((v) => ({ data: { ok: true, esperado_cents: v }, error: null }));
        return Promise.resolve({
          data: mocks.previa === null ? null : { ok: true, esperado_cents: mocks.previa },
          error: mocks.erroDaPrevia,
        });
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
  mocks.erroDeRede = new Error("rede");
  mocks.pedidosDePrevia = [];
  mocks.rpcs = 0;
  mocks.tabelasLidas = [];
});
afterEach(() => {
  LOJA.timezone = "America/Sao_Paulo";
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
    // e o banco nem foi perguntado: a contagem às cegas não é só da tela
    expect(mocks.pedidosDePrevia).toEqual([]);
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
    expect(mocks.pedidosDePrevia).toEqual([{ _session_id: "s1", _contado_cents: 9000 }]);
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

  it("com o esperado ainda a caminho, o valor já está travado e não dá para fechar", async () => {
    mocks.segurarPrevia = true;
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    expect(campo.readOnly).toBe(true);
    expect(texto()).toContain("Conferindo o esperado…");
    expect(texto()).not.toContain("Esperado em caixa");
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
    await contarE(campo, "90,00");
    expect(texto()).toContain("Conferindo o esperado…");
    await act(() => vi.advanceTimersByTimeAsync(9_000));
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
    ["resposta vazia (null)", null, null],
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

describe("Financeiro: aba Abrir e fechar caixa", () => {
  it("é um atalho para /admin/caixa, sem abrir nem fechar caixa ali", () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Tela = Financeiro.options.component as ComponentType;
    render(
      <QueryClientProvider client={cliente}>
        <Tela />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("link", { name: "Abrir e fechar caixa" }).getAttribute("href")).toBe(
      "/admin/caixa",
    );
    expect(screen.queryByLabelText("Valor abertura (R$)")).toBeNull();
    expect(screen.queryByRole("button", { name: /fechar caixa/i })).toBeNull();
  });
});

// A prévia envelhece se entrar movimento depois: a tela diz de quando é a conta (relógio da loja)
// e deixa buscar de novo, sem perder o foco nem mostrar o número antigo como se fosse novo.
describe("prévia com a hora da conta e Atualizar", () => {
  // 17:05 UTC = 14:05 no relógio da loja (America/Sao_Paulo), qualquer que seja o fuso do processo
  const AS_14_05 = new Date("2026-12-24T17:05:00Z");
  const atualizar = () => screen.getByRole("button", { name: /atualizar o esperado em caixa/i });
  const regiao = () => screen.getByRole("dialog").querySelector('[aria-live="polite"]')!;

  async function conferidoAs1405() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(AS_14_05);
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    return campo;
  }
  async function aposDezMinutosClicarAtualizar() {
    vi.setSystemTime(new Date(AS_14_05.getTime() + 10 * 60_000));
    atualizar().focus();
    await act(async () => {
      fireEvent.click(atualizar());
    });
  }

  it("o valor sai junto da hora da conta, na região que o leitor de tela anuncia", async () => {
    await conferidoAs1405();
    expect(regiao().getAttribute("aria-atomic")).toBe("true");
    expect(regiao().textContent!.replace(/\u00a0/g, " ")).toBe(
      "Esperado em caixa: R$ 170,00, consultado às 14:05",
    );
    // botão com nome claro e alvo de 44 px
    expect(atualizar().className).toContain("min-h-11");
    expect(atualizar().className).toContain("min-w-11");
    // desabilitado por aria-disabled também parece desabilitado
    expect(atualizar().className).toContain("aria-disabled:opacity-60");
  });

  it("na contagem às cegas a região existe, vazia, e não há Atualizar", async () => {
    const campo = await abrirFechamento();
    digitar(campo, "90,00");
    expect(regiao().textContent).toBe("");
    expect(screen.queryByRole("button", { name: /atualizar o esperado em caixa/i })).toBeNull();
  });

  it("Atualizar busca de novo; se mudou, mostra a hora nova e o que era antes, e refaz a diferença", async () => {
    await conferidoAs1405();
    mocks.previa = 18000;
    await aposDezMinutosClicarAtualizar();
    expect(mocks.pedidosDePrevia).toHaveLength(2);
    expect(texto()).toContain("Esperado em caixa: R$ 180,00, consultado às 14:15");
    expect(texto()).toContain(
      "O esperado mudou: era R$ 170,00 às 14:05. Confira a diferença de novo.",
    );
    expect(texto()).toContain("-R$ 90,00");
    // o foco fica no botão (nada de roubar o foco para anunciar)
    expect(document.activeElement).toBe(atualizar());
  });

  it("loja de Manaus: a hora da conta e a de antes saem no relógio de lá", async () => {
    LOJA.timezone = "America/Manaus";
    await conferidoAs1405();
    mocks.previa = 18000;
    await aposDezMinutosClicarAtualizar();
    expect(texto()).toContain("Esperado em caixa: R$ 180,00, consultado às 13:15");
    expect(texto()).toContain("O esperado mudou: era R$ 170,00 às 13:05.");
  });

  it("Atualizar com o mesmo valor: só a hora muda, sem aviso de mudança", async () => {
    await conferidoAs1405();
    await aposDezMinutosClicarAtualizar();
    expect(texto()).toContain("Esperado em caixa: R$ 170,00, consultado às 14:15");
    expect(texto()).not.toContain("O esperado mudou");
  });

  it("enquanto atualiza, o número antigo fica com a hora antiga e marcado, e o botão não repete o pedido", async () => {
    await conferidoAs1405();
    mocks.segurarPrevia = true;
    await aposDezMinutosClicarAtualizar();
    expect(texto()).toContain("Esperado em caixa: R$ 170,00, consultado às 14:05 (atualizando…)");
    expect(atualizar().getAttribute("aria-disabled")).toBe("true");
    // aria-disabled em vez de disabled: o botão continua focável
    expect((atualizar() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(atualizar());
    expect(mocks.pedidosDePrevia).toHaveLength(2);
  });

  it("erro ao atualizar: fica o último valor com a hora dele, diz que não atualizou e deixa tentar de novo", async () => {
    await conferidoAs1405();
    mocks.erroDaPrevia = { message: "boom" };
    await aposDezMinutosClicarAtualizar();
    expect(texto()).toContain("Esperado em caixa: R$ 170,00, consultado às 14:05");
    expect(texto()).toContain("Não foi possível atualizar o esperado agora");
    expect(atualizar().textContent).toContain("Tentar de novo");
    // o nome acessível contém o texto visível
    expect(atualizar().getAttribute("aria-label")).toContain("Tentar de novo");
    mocks.erroDaPrevia = null;
    mocks.previa = 18000;
    await act(async () => {
      fireEvent.click(atualizar());
    });
    expect(texto()).toContain("Esperado em caixa: R$ 180,00, consultado às 14:15");
  });

  it("sem conexão ao atualizar: mostra o último valor com a hora e diz que não atualizou", async () => {
    await conferidoAs1405();
    mocks.derrubarPrevia = true;
    mocks.erroDeRede = new TypeError("Failed to fetch");
    await aposDezMinutosClicarAtualizar();
    expect(texto()).toContain("Esperado em caixa: R$ 170,00, consultado às 14:05");
    expect(texto()).toContain("Sem conexão: o esperado acima não foi atualizado.");
    expect(confirmar().disabled).toBe(false);
  });

  it("sem conexão já na primeira conta: sem número, com a ressalva e com Tentar de novo", async () => {
    mocks.derrubarPrevia = true;
    mocks.erroDeRede = new TypeError("Failed to fetch");
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    expect(texto()).not.toContain("Esperado em caixa");
    expect(texto()).toContain("Sem conexão: não foi possível conferir o esperado agora");
    expect(atualizar().textContent).toContain("Tentar de novo");
    // Tentar de novo sem valor ainda: a região diz que está conferindo (não fica vazia)
    mocks.segurarPrevia = true;
    await act(async () => {
      fireEvent.click(atualizar());
    });
    expect(texto()).toContain("Conferindo o esperado…");
    expect(texto()).not.toContain("Sem conexão");
    // o rótulo não troca para "Atualizar" no meio da nova tentativa sem valor
    expect(atualizar().textContent).toContain("Tentar de novo");
  });

  it("o aviso de que o número mudou fica mesmo se a atualização seguinte falha", async () => {
    await conferidoAs1405();
    mocks.previa = 18000;
    await aposDezMinutosClicarAtualizar();
    mocks.derrubarPrevia = true;
    mocks.erroDeRede = new TypeError("Failed to fetch");
    await act(async () => {
      fireEvent.click(atualizar());
    });
    expect(texto()).toContain("Esperado em caixa: R$ 180,00, consultado às 14:15");
    expect(texto()).toContain("O esperado mudou: era R$ 170,00 às 14:05");
    expect(texto()).toContain("Sem conexão: o esperado acima não foi atualizado.");
  });

  it("a hora é a do pedido: uma resposta que demora não parece mais nova do que é", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(AS_14_05);
    let responder: (v: unknown) => void = () => {};
    mocks.segurarPrevia = false;
    const original = mocks.previa;
    mocks.previa = new Promise((r) => (responder = r));
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    // a resposta chega 3 minutos depois do pedido
    vi.setSystemTime(new Date(AS_14_05.getTime() + 3 * 60_000));
    await act(async () => {
      responder(original);
    });
    expect(texto()).toContain("consultado às 14:05");
  });

  it("resposta que chega depois do prazo ainda vale e preenche o esperado", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(AS_14_05);
    let responder: (v: unknown) => void = () => {};
    mocks.previa = new Promise((r) => (responder = r));
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    expect(texto()).toContain("Não foi possível conferir o esperado agora");
    await act(async () => {
      responder(17000);
    });
    expect(texto()).toContain("Esperado em caixa: R$ 170,00, consultado às 14:05");
    expect(texto()).not.toContain("Não foi possível conferir");
  });

  it("atualizar de novo com o mesmo valor não apaga o aviso de que ele mudou", async () => {
    await conferidoAs1405();
    mocks.previa = 18000;
    await aposDezMinutosClicarAtualizar();
    await act(async () => {
      fireEvent.click(atualizar());
    });
    expect(mocks.pedidosDePrevia).toHaveLength(3);
    expect(texto()).toContain("O esperado mudou: era R$ 170,00 às 14:05");
  });

  it("sem permissão depois de já ter um valor: diz que o valor é o da hora indicada", async () => {
    await conferidoAs1405();
    mocks.erroDaPrevia = { message: "forbidden", code: "42501" };
    await aposDezMinutosClicarAtualizar();
    expect(texto()).toContain("Esperado em caixa: R$ 170,00, consultado às 14:05");
    expect(texto()).toContain(
      "Você não tem permissão para atualizar o esperado deste caixa; o valor acima é o da hora indicada.",
    );
    // o botão em foco fica (aria-disabled), e o foco não cai para fora
    expect(document.activeElement).toBe(atualizar());
    expect(atualizar().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(atualizar());
    expect(mocks.pedidosDePrevia).toHaveLength(2);
  });

  it("sem permissão: diz isso, sem número e sem botão de atualizar (tentar de novo não adianta)", async () => {
    mocks.erroDaPrevia = { message: "forbidden", code: "42501" };
    const campo = await abrirFechamento();
    await contarE(campo, "90,00");
    expect(texto()).toContain("Você não tem permissão para ver o esperado deste caixa");
    expect(texto()).not.toContain("Esperado em caixa");
    expect(texto()).toContain("Diferença: —");
    expect(screen.queryByRole("button", { name: /atualizar o esperado em caixa/i })).toBeNull();
    expect(confirmar().disabled).toBe(false);
  });
});
