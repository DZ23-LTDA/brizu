import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement } from "react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Item 1.292: Lançar com data, forma e "Saiu do caixa?"; corrigir e cancelar o que foi lançado à mão, com motivo; ver o mês passado.

const mocks = vi.hoisted(() => ({
  respostas: {} as Record<string, { data: unknown; error: unknown }>,
  chamadas: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  itens: [] as unknown[],
  mudados: [] as unknown[],
  erro: vi.fn(),
  sucesso: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => [],
  Outlet: () => null,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: { id: "shop-a", timezone: "America/Sao_Paulo" },
    shopId: "shop-a",
    loading: false,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));
vi.mock("@/components/ui/tabs", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Tabs: Passa, TabsList: Passa, TabsTrigger: Passa, TabsContent: Passa };
});
// Select do Radix vira <select> nativo (o jsdom não abre o popover)
vi.mock("@/components/ui/select", () => {
  const opcoesDe = (filhos: ReactNode): ReactElement[] => {
    const saida: ReactElement[] = [];
    Children.forEach(filhos, (f) => {
      if (!isValidElement(f)) return;
      const props = f.props as { value?: string; children?: ReactNode };
      if (props.value !== undefined && (f.type as { __item?: boolean }).__item) saida.push(f);
      else saida.push(...opcoesDe(props.children));
    });
    return saida;
  };
  // o rótulo aponta para o gatilho
  const idDe = (filhos: ReactNode) => {
    let id: string | undefined;
    Children.forEach(filhos, (f) => {
      if (isValidElement(f)) id ??= (f.props as { id?: string }).id;
    });
    return id;
  };
  const Select = ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    disabled?: boolean;
    onValueChange?: (v: string) => void;
    children: ReactNode;
  }) => (
    <select
      id={idDe(children)}
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => onValueChange?.(e.target.value)}
    >
      <option value="">--</option>
      {opcoesDe(children).map((o) => {
        const p = o.props as { value: string; children: ReactNode };
        return (
          <option key={p.value} value={p.value}>
            {p.children}
          </option>
        );
      })}
    </select>
  );
  const SelectItem = Object.assign(() => null, { __item: true });
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select,
    SelectItem,
    SelectContent: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.chamadas.push({ nome, args });
      if (mocks.respostas[nome]) return Promise.resolve(mocks.respostas[nome]);
      const data: Record<string, unknown> = {
        brizu_financeiro_do_mes: { receitas_centavos: 0, despesas_centavos: 0, categorias: [] },
        brizu_financeiro_lancamentos: { itens: mocks.itens, proximo: null },
        brizu_lancamentos_mudados: mocks.mudados,
      };
      return Promise.resolve({ data: data[nome] ?? { ok: true }, error: null });
    },
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        order: () => q,
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve({
            data: [{ id: "aluguel", name: "Aluguel", kind: "expense" }],
            error: null,
          }).then(ok),
      };
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/financeiro");
const Pagina = Route.options.component as ComponentType;

function renderizar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Pagina />
    </QueryClientProvider>,
  );
}
const lidas = (nome: string) => mocks.chamadas.filter((c) => c.nome === nome).map((c) => c.args);
const mudar = (rotulo: string, value: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value } });
const clicar = (nome: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: nome }));
  });
async function preencher(tipo: string, valor: string, forma: string, dia?: string) {
  await screen.findByLabelText("Tipo");
  mudar("Tipo", tipo);
  mudar("Valor (R$)", valor);
  mudar("Forma", forma);
  if (dia) mudar("Data", dia);
}
const linha = (mais: Record<string, unknown>) => ({
  id: "l1",
  tipo: "expense",
  centavos: 120000,
  dia: "2027-01-02",
  descricao: "Aluguel de dezembro",
  categoria: "Aluguel",
  categoria_id: "aluguel",
  origem: "manual",
  forma: "pix",
  quem: "Ana Exemplo",
  caixa: null,
  ...mais,
});

beforeEach(() => {
  // 2 de janeiro de 2027, 10h em Brasília
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-02T13:00:00Z") });
  mocks.respostas = {};
  mocks.chamadas = [];
  mocks.itens = [];
  mocks.mudados = [];
  mocks.erro.mockReset();
  mocks.sucesso.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Lançar", () => {
  it("o aluguel de dezembro, lançado em janeiro, vai com a data e a tela passa a mostrar dezembro", async () => {
    renderizar();
    await preencher("expense", "1.200,00", "pix", "2026-12-30");
    await screen.findByRole("option", { name: "Aluguel" });
    mudar("Categoria", "aluguel");
    mudar("Descrição", "Aluguel");
    expect(screen.queryByText("Saiu do caixa?")).toBeNull();
    await clicar("Lançar");
    expect(lidas("brizu_lancar")).toEqual([
      {
        _shop_id: "shop-a",
        _tipo: "expense",
        _valor_cents: 120000,
        _dia: "2026-12-30",
        _forma: "pix",
        _categoria: "aluguel",
        _descricao: "Aluguel",
        _pelo_caixa: false,
        _chave: expect.any(String),
      },
    ]);
    expect(await screen.findByText("(dezembro de 2026)")).toBeTruthy();
    expect(lidas("brizu_financeiro_do_mes").at(-1)).toEqual({
      _shop_id: "shop-a",
      _mes: "2026-12-01",
    });
    expect(lidas("brizu_financeiro_lancamentos").at(-1)).toMatchObject({
      _antes_do_dia: "2026-12-31",
      _antes_de: "infinity",
    });
  });

  it.each([
    ["expense", "Saiu do caixa?", "Diga se o dinheiro saiu do caixa."],
    ["income", "Entrou no caixa?", "Diga se o dinheiro entrou no caixa."],
  ])(
    "%s em dinheiro hoje: pergunta do caixa, sem resposta pronta",
    async (tipo, pergunta, falta) => {
      renderizar();
      await preencher(tipo, "30,00", "cash");
      expect(screen.getByRole("group", { name: pergunta })).toBeTruthy();
      await clicar("Lançar");
      expect(mocks.erro).toHaveBeenCalledWith(falta);
      expect(lidas("brizu_lancar")).toHaveLength(0);
      fireEvent.click(screen.getByRole("radio", { name: "Sim" }));
      await clicar("Lançar");
      expect(lidas("brizu_lancar")[0]).toMatchObject({ _pelo_caixa: true, _dia: "2027-01-02" });
    },
  );

  it("respondeu Sim e depois trocou para Pix: não passa pelo caixa", async () => {
    renderizar();
    await preencher("expense", "30,00", "cash");
    fireEvent.click(screen.getByRole("radio", { name: "Sim" }));
    mudar("Forma", "pix");
    await clicar("Lançar");
    expect(lidas("brizu_lancar")[0]).toMatchObject({ _pelo_caixa: false, _forma: "pix" });
  });

  it.each([
    ["sem forma", "30,00", "", undefined, "Escolha a forma."],
    ["amanhã", "30,00", "pix", "2027-01-03", "Escolha uma data até hoje."],
    ["zero", "0,00", "pix", undefined, "Informe um valor maior que zero."],
  ])("%s: não envia", async (_caso, valor, forma, dia, frase) => {
    renderizar();
    await preencher("expense", valor, forma, dia);
    await clicar("Lançar");
    expect(mocks.erro).toHaveBeenCalledWith(frase);
    expect(lidas("brizu_lancar")).toHaveLength(0);
  });

  it("a resposta se perdeu: repetir usa a mesma chave; mudar o valor, outra", async () => {
    mocks.respostas.brizu_lancar = { data: null, error: { message: "Failed to fetch" } };
    renderizar();
    await preencher("expense", "30,00", "pix");
    await clicar("Lançar");
    await clicar("Lançar");
    mudar("Valor (R$)", "31,00");
    await clicar("Lançar");
    const [a, b, c] = lidas("brizu_lancar").map((x) => x._chave);
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    // pode ter gravado: a lista foi relida
    expect(lidas("brizu_financeiro_lancamentos").length).toBeGreaterThan(1);
  });

  it("caixa fechado: diz o que fazer e mantém o que foi digitado", async () => {
    mocks.respostas.brizu_lancar = { data: { ok: false, code: "CAIXA_FECHADO" }, error: null };
    renderizar();
    await preencher("expense", "30,00", "cash");
    fireEvent.click(screen.getByRole("radio", { name: "Sim" }));
    await clicar("Lançar");
    expect(mocks.erro).toHaveBeenCalledWith(
      "O caixa está fechado. Abra o caixa ou diga que o dinheiro não saiu dele.",
    );
    expect((screen.getByLabelText("Valor (R$)") as HTMLInputElement).value).toBe("30,00");
  });
});

describe("O mês", () => {
  it("anterior e seguinte; o seguinte para no mês corrente", async () => {
    renderizar();
    const seguinte = (await screen.findByRole("button", {
      name: "Mês seguinte",
    })) as HTMLButtonElement;
    expect(seguinte.disabled).toBe(true);
    expect(screen.getByText("(mês atual)")).toBeTruthy();
    await clicar("Mês anterior");
    expect(screen.getByText("(dezembro de 2026)")).toBeTruthy();
    await clicar("Mês seguinte");
    expect(screen.getByText("(mês atual)")).toBeTruthy();
  });

  it("para 24 meses atrás", async () => {
    renderizar();
    const anterior = (await screen.findByRole("button", {
      name: "Mês anterior",
    })) as HTMLButtonElement;
    for (let i = 0; i < 23; i++) fireEvent.click(anterior);
    expect(anterior.disabled).toBe(false);
    fireEvent.click(anterior);
    expect(screen.getByText("(janeiro de 2025)")).toBeTruthy();
    expect(anterior.disabled).toBe(true);
  });
});

describe("Corrigir e cancelar", () => {
  it("só o lançado aqui tem os botões; o antigo explica o que fazer; o da comanda, nada", async () => {
    mocks.itens = [
      linha({}),
      linha({ id: "l2", descricao: "Antigo", origem: "antigo", forma: null, quem: null }),
      linha({ id: "l3", descricao: "Comanda 12", origem: null, forma: null, quem: null }),
    ];
    renderizar();
    await screen.findByText("Aluguel de dezembro");
    expect(screen.getAllByRole("button", { name: /^Corrigir/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Cancelar lançamento/ })).toHaveLength(1);
    expect(
      screen.getAllByText(
        "Lançado antes desta função. Para acertar, faça um lançamento contrário.",
      ),
    ).toHaveLength(1);
    expect(screen.getByText(/Lançado por Ana Exemplo/)).toBeTruthy();
  });

  it("corrige com motivo, e relê o mês, a lista e os corrigidos", async () => {
    mocks.itens = [linha({})];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /^Corrigir/ }));
    const janela = await screen.findByRole("dialog");
    const valor = within(janela).getByLabelText("Valor (R$)") as HTMLInputElement;
    expect(valor.value).toBe("1.200,00");
    fireEvent.change(valor, { target: { value: "120,00" } });
    fireEvent.click(within(janela).getByRole("button", { name: "Salvar" }));
    expect(mocks.erro).toHaveBeenCalledWith("Escreva o motivo.");
    fireEvent.change(within(janela).getByLabelText("Motivo"), {
      target: { value: "um zero a mais" },
    });
    mocks.chamadas = [];
    await act(async () => {
      fireEvent.click(within(janela).getByRole("button", { name: "Salvar" }));
    });
    expect(lidas("brizu_corrigir_lancamento")).toEqual([
      {
        _lancamento_id: "l1",
        _valor_cents: 12000,
        _dia: "2027-01-02",
        _forma: "pix",
        _categoria: "aluguel",
        _descricao: "Aluguel de dezembro",
        _motivo: "um zero a mais",
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    for (const leitura of [
      "brizu_financeiro_do_mes",
      "brizu_financeiro_lancamentos",
      "brizu_lancamentos_mudados",
    ])
      expect(lidas(leitura), leitura).toHaveLength(1);
  });

  it("caixa já fechado: não oferece cancelar, e só categoria e descrição mudam", async () => {
    mocks.itens = [linha({ forma: "cash", caixa: "closed" })];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /^Corrigir/ }));
    const janela = await screen.findByRole("dialog");
    const campo = (nome: string) =>
      (within(janela).getByLabelText(nome) as HTMLInputElement).disabled;
    expect(["Valor (R$)", "Data", "Forma", "Categoria", "Descrição"].map(campo)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(
      within(janela).getByText(
        "Este lançamento passou por um caixa que já fechou. Só a categoria e a descrição podem mudar.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Cancelar lançamento/, hidden: true })).toBeNull();
  });

  it("cancela com motivo e avisa para onde vai", async () => {
    mocks.itens = [linha({})];
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /^Cancelar lançamento/ }));
    const janela = await screen.findByRole("dialog");
    expect(janela.textContent).toContain(
      "Ele sai dos totais e fica em Corrigidos e cancelados, com o motivo.",
    );
    fireEvent.change(within(janela).getByLabelText("Motivo"), { target: { value: "repetido" } });
    await act(async () => {
      fireEvent.click(within(janela).getByRole("button", { name: "Cancelar lançamento" }));
    });
    expect(lidas("brizu_cancelar_lancamento")).toEqual([
      { _lancamento_id: "l1", _motivo: "repetido" },
    ]);
  });

  it("a lista do que mudou mostra o antes, o depois, quem, quando e o motivo", async () => {
    const lado = { dia: "2026-12-30", forma: "pix", categoria: "Aluguel", descricao: null };
    mocks.mudados = [
      {
        id: "h1",
        cancelado: false,
        tipo: "expense",
        explicacao: "um zero a mais",
        quando: "2027-01-02T13:00:00Z",
        quem: "Ana Exemplo",
        antes: { ...lado, centavos: 120000 },
        depois: { ...lado, centavos: 12000 },
      },
    ];
    renderizar();
    const item = (await screen.findByText("Despesa corrigida")).closest("li")!;
    const texto = item.textContent!.replace(/\s/g, " ");
    expect(texto).toContain("Antes: R$ 1.200,00 · 30/12/2026 · PIX · Aluguel");
    expect(texto).toContain("Depois: R$ 120,00 · 30/12/2026 · PIX · Aluguel");
    expect(texto).toContain("Motivo: um zero a mais. Ana Exemplo, 02/01/2027, 10:00");
  });
});
