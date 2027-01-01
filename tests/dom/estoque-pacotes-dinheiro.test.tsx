import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpcDeContato } from "../setup/supabase-mock";
import type { VendaDePacotes } from "@/lib/financeiro/packages.functions";

// Estoque (preço e custo) e pacotes vendidos (preço pago): dinheiro lido só com inteiros.
// Antes, o estoque lia "1.234" (sem vírgula) como 1,234 → R$ 1,23, e Math.round(1.005 * 100)
// perdia o centavo; os pacotes liam "1.234,56" como 1,234 → R$ 1,23.

const mocks = vi.hoisted(() => ({
  papel: "owner",
  componentes: [] as Array<() => ReactNode>,
  upsert: vi.fn(),
  purchase: vi.fn(),
  consume: vi.fn(),
  opcoes: vi.fn(),
  erro: vi.fn(),
  sucesso: vi.fn(),
  loja: { id: "shop-a", timezone: "America/Sao_Paulo" },
  vendidos: [] as unknown[],
  venda: {} as VendaDePacotes,
  definirRecepcao: vi.fn(),
}));
const VENDA_DA_GESTAO: VendaDePacotes = {
  recepcao_vende: true,
  pode_mudar: false,
  pode_vender: true,
  preco_livre: true,
  pacotes: [
    {
      id: "pkg-1",
      name: "10 cortes",
      price_cents: 50000,
      validity_days: null,
      total_sessions: 10,
      service_ids: [],
      a_venda: true,
    },
  ],
};

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componentes.push(opcoes.component);
    return opcoes;
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [{ kind: "admin", shopId: mocks.loja.id, role: mocks.papel }],
  }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  // objeto ESTÁVEL, como o do hook real: um novo a cada render reexecutaria o reload sem fim
  useActiveShop: () => ({ shop: mocks.loja, shopId: "shop-a", loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));
vi.mock("@/lib/loja/inventory-core.functions", () => ({
  listInventoryItems: () =>
    Promise.resolve({
      items: [
        {
          id: "prod-1",
          name: "Pomada",
          sku: null,
          price_cents: 123456,
          cost_cents: 100,
          stock_qty: 3,
          min_stock: 1,
          unit: "un",
          active: true,
        },
      ],
    }),
  recordStockMovement: vi.fn(),
  upsertInventoryItem: (arg: unknown) => mocks.upsert(arg),
}));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listClientPackages: () => Promise.resolve(mocks.vendidos),
  lerVendaDePacotes: () => Promise.resolve(mocks.venda),
  definirRecepcaoVendePacote: (arg: unknown) => mocks.definirRecepcao(arg),
  purchaseClientPackage: (arg: unknown) => mocks.purchase(arg),
  consumePackageSession: (arg: unknown) => mocks.consume(arg),
  listSessionOptions: () => mocks.opcoes(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // 3661: a busca de cliente passa por brizu_lista_de_clientes (o contato saiu da leitura direta da tabela)
    rpc: (nome: string, args: unknown) =>
      Promise.resolve(
        rpcDeContato({
          listaDeClientes: () => ({
            fichas: [{ id: "cli-1", name: "Ana", phone: null }],
            proximo: null,
            total: 1,
          }),
        })[nome]?.(args) ?? { data: null, error: null },
      ),
  },
}));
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
  const Select = ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    children: ReactNode;
  }) => (
    <select value={value ?? ""} onChange={(e) => onValueChange?.(e.target.value)}>
      <option value="">--</option>
      {opcoesDe(children).map((o) => {
        const p = o.props as { value: string; children: ReactNode };
        return (
          <option key={p.value} value={p.value}>
            {p.value}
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

await import("@/routes/_authenticated/admin/estoque");
await import("@/routes/_authenticated/admin/pacotes-vendidos");
const [Estoque, TelaDePacotes] = mocks.componentes as [() => ReactNode, () => ReactNode];
function PacotesVendidos(): ReactNode {
  const [cliente] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={cliente}>
      <TelaDePacotes />
    </QueryClientProvider>
  );
}

function comQuery(Tela: () => ReactNode) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.papel = "owner";
  // a busca de cliente (cmdk) precisa destes dois no jsdom
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  mocks.upsert.mockReset().mockResolvedValue({ ok: true });
  mocks.purchase.mockReset().mockResolvedValue({ ok: true });
  mocks.consume.mockReset().mockResolvedValue({ ok: true, sessionsLeft: 4 });
  mocks.erro.mockReset();
  mocks.sucesso.mockReset();
  mocks.vendidos = [];
  mocks.venda = VENDA_DA_GESTAO;
  mocks.definirRecepcao.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("Estoque: preço e custo", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234.56", 123456],
    ["R$ 1.234,56", 123456],
    ["1.234", 123400],
    ["1.000.000,00", 100000000],
    ["1,005", Number.NaN],
  ])("preço %j → %d centavos", async (digitado, centavos) => {
    comQuery(Estoque);
    fireEvent.click(await screen.findByRole("button", { name: /novo produto/i }));
    const dialogo = await screen.findByRole("dialog");
    fireEvent.change(within(dialogo).getAllByRole("textbox")[0]!, { target: { value: "Gel" } });
    fireEvent.change(within(dialogo).getByLabelText("Preço de venda"), {
      target: { value: digitado },
    });
    fireEvent.change(within(dialogo).getByLabelText("Custo"), { target: { value: "1,05" } });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /salvar|criar/i }));
    });
    if (Number.isNaN(centavos)) {
      await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
      expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/Preço e custo: Use o formato/);
      expect(mocks.upsert).not.toHaveBeenCalled();
      return;
    }
    await waitFor(() => expect(mocks.upsert).toHaveBeenCalledTimes(1));
    expect(mocks.upsert.mock.calls[0]![0]).toMatchObject({
      data: { name: "Gel", priceCents: centavos, costCents: 105 },
    });
  });

  it("ao editar, o preço do banco aparece como '1.234,56' e volta igual", async () => {
    comQuery(Estoque);
    await screen.findByText("Pomada");
    // o lápis (editar) é o botão ao lado do "Movimentar estoque" na linha do produto
    const acoes = screen.getByTitle("Movimentar estoque").parentElement!;
    const editar = Array.from(acoes.querySelectorAll("button")).find(
      (b) => b.getAttribute("title") !== "Movimentar estoque",
    );
    fireEvent.click(editar!);
    const dialogo = await screen.findByRole("dialog");
    const preco = within(dialogo).getByLabelText("Preço de venda") as HTMLInputElement;
    expect(preco.value).toBe("1.234,56");
    expect((within(dialogo).getByLabelText("Custo") as HTMLInputElement).value).toBe("1,00");
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /salvar|atualizar/i }));
    });
    await waitFor(() => expect(mocks.upsert).toHaveBeenCalledTimes(1));
    expect(mocks.upsert.mock.calls[0]![0]).toMatchObject({
      data: { priceCents: 123456, costCents: 100 },
    });
  });
});

describe("Estoque: teto do servidor", () => {
  it("preço acima de R$ 1.000.000,00 avisa no campo e não salva", async () => {
    comQuery(Estoque);
    fireEvent.click(await screen.findByRole("button", { name: /novo produto/i }));
    const dialogo = await screen.findByRole("dialog");
    fireEvent.change(within(dialogo).getAllByRole("textbox")[0]!, { target: { value: "Gel" } });
    fireEvent.change(within(dialogo).getByLabelText("Preço de venda"), {
      target: { value: "1.000.000,01" },
    });
    expect(within(dialogo).getByText("Valor máximo: R$ 1.000.000,00.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /salvar/i }));
    });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/no máximo R\$ 1\.000\.000,00/);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe("Estoque: preço vazio", () => {
  it("preço de venda vazio não cria produto de graça; custo vazio é zero", async () => {
    comQuery(Estoque);
    fireEvent.click(await screen.findByRole("button", { name: /novo produto/i }));
    const dialogo = await screen.findByRole("dialog");
    fireEvent.change(within(dialogo).getAllByRole("textbox")[0]!, { target: { value: "Gel" } });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /salvar/i }));
    });
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/^Informe o preço de venda/);
    expect(mocks.upsert).not.toHaveBeenCalled();

    fireEvent.change(within(dialogo).getByLabelText("Preço de venda"), {
      target: { value: "0,00" },
    });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /salvar/i }));
    });
    await waitFor(() => expect(mocks.upsert).toHaveBeenCalledTimes(1));
    expect(mocks.upsert.mock.calls[0]![0]).toMatchObject({ data: { priceCents: 0, costCents: 0 } });
  });
});

describe("Pacotes vendidos: preço pago", () => {
  async function venderCom(precoDigitado: string, forma: string = "pix", Tela = PacotesVendidos) {
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /vender pacote/i }));
    const dialogo = await screen.findByRole("dialog");
    // o cliente se ESCOLHE numa busca no servidor (a lista inteira não cabe numa leitura)
    fireEvent.click(await within(dialogo).findByText("Ana"));
    const [pacote, formaDePagamento] = within(dialogo)
      .getAllByRole("combobox")
      .filter((c) => c.tagName === "SELECT") as HTMLSelectElement[];
    fireEvent.change(pacote!, { target: { value: "pkg-1" } });
    if (forma) fireEvent.change(formaDePagamento!, { target: { value: forma } });
    fireEvent.change(within(dialogo).getByLabelText(/preço pago/i), {
      target: { value: precoDigitado },
    });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /confirmar venda/i }));
    });
  }

  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234.56", 123456],
    ["R$ 1.234,56", 123456],
  ])("%j vende por %d centavos", async (digitado, centavos) => {
    await venderCom(digitado);
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
    expect(mocks.purchase.mock.calls[0]![0]).toMatchObject({
      data: {
        packageId: "pkg-1",
        clientId: "cli-1",
        pricePaidCents: centavos,
        paymentMethod: "pix",
      },
    });
    expect(mocks.purchase.mock.calls[0]![0].data.pedidoId).toMatch(/^[0-9a-f-]{36}$/);
  });

  // 20261124003494: a mesma venda em mais de uma forma
  async function dividir(preco: string, partes: Array<[string, string]>) {
    await venderCom(preco, "");
    mocks.erro.mockClear();
    const dialogo = await screen.findByRole("dialog");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Dividir em mais de uma forma" }));
    const selects = () =>
      within(dialogo)
        .getAllByRole("combobox")
        .filter((c) => c.tagName === "SELECT") as HTMLSelectElement[];
    partes.forEach(([forma, valor], i) => {
      fireEvent.change(selects()[i + 1]!, { target: { value: forma } });
      fireEvent.change(within(dialogo).getByLabelText(`Valor da forma ${i + 1} (R$)`), {
        target: { value: valor },
      });
    });
    return dialogo;
  }
  const confirmar = (dialogo: HTMLElement) =>
    act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /confirmar venda/i }));
    });

  it("dividida: manda cada forma com o valor, o preço que a tela mostrou e nenhuma forma única", async () => {
    const dialogo = await dividir("100,00", [
      ["cash", "40,00"],
      ["pix", "60,00"],
    ]);
    expect(within(dialogo).getByText("As formas somam o valor a receber.")).toBeTruthy();
    expect(within(dialogo).getByText(/entra no caixa aberto/)).toBeTruthy();
    await confirmar(dialogo);
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
    const { data } = mocks.purchase.mock.calls[0]![0];
    expect(data).toMatchObject({ formas: { cash: 4000, pix: 6000 }, pricePaidCents: 10000 });
    expect(data.paymentMethod).toBeUndefined();
  });

  it("em dinheiro: mostra o troco, e com menos do que falta não vende", async () => {
    await venderCom("", "");
    const dialogo = await screen.findByRole("dialog");
    fireEvent.change(within(dialogo).getByLabelText(/preço pago/i), { target: { value: "90,00" } });
    const forma = within(dialogo)
      .getAllByRole("combobox")
      .filter((c) => c.tagName === "SELECT")[1] as HTMLSelectElement;
    fireEvent.change(forma, { target: { value: "cash" } });
    const recebido = within(dialogo).getByLabelText("Recebido em dinheiro (R$)");
    fireEvent.change(recebido, { target: { value: "50,00" } });
    await confirmar(dialogo);
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/Faltam R\$\s40,00 em dinheiro/);
    expect(mocks.purchase).not.toHaveBeenCalled();
    fireEvent.change(recebido, { target: { value: "100,00" } });
    expect(within(dialogo).getByText(/Troco: R\$\s10,00/)).toBeTruthy();
    await confirmar(dialogo);
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
  });

  it("dividida e sem preço digitado: vale o preço do pacote que está na tela", async () => {
    const dialogo = await dividir("", [
      ["credit", "1,00"],
      ["pix", "1,00"],
    ]);
    await confirmar(dialogo);
    expect(mocks.purchase).not.toHaveBeenCalled();
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/Falta distribuir/);
  });

  it("dividida que não soma não sai da tela; voltar para uma forma só manda a forma única", async () => {
    const dialogo = await dividir("100,00", [
      ["cash", "40,00"],
      ["pix", "50,00"],
    ]);
    await confirmar(dialogo);
    expect(mocks.purchase).not.toHaveBeenCalled();
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/Falta distribuir R\$\s10,00/);
    fireEvent.click(within(dialogo).getByRole("button", { name: "Usar uma forma só" }));
    const forma = within(dialogo)
      .getAllByRole("combobox")
      .filter((c) => c.tagName === "SELECT")[1] as HTMLSelectElement;
    fireEvent.change(forma, { target: { value: "debit" } });
    await confirmar(dialogo);
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
    const { data } = mocks.purchase.mock.calls[0]![0];
    expect(data.paymentMethod).toBe("debit");
    expect(data.formas).toBeUndefined();
  });

  it("sem a forma de pagamento não vende e pede a forma", async () => {
    await venderCom("10,00", "");
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/forma de pagamento/i);
    expect(mocks.purchase).not.toHaveBeenCalled();
  });

  it("a nova tentativa depois de uma falha manda o MESMO pedido (o servidor não vende duas vezes)", async () => {
    mocks.purchase
      .mockRejectedValueOnce(new Error("rede caiu"))
      .mockResolvedValueOnce({ vendaAnteriorEntrou: false, jaVendido: true });
    await venderCom("10,00", "cash");
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
    const dialogo = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /confirmar venda/i }));
    });
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(2));
    const [primeira, segunda] = mocks.purchase.mock.calls.map((c) => c[0].data);
    expect(segunda.paymentMethod).toBe("cash");
    expect(segunda.pedidoId).toBe(primeira.pedidoId);
    // a primeira tinha entrado sem a resposta chegar: a tela diz que é uma venda só
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledTimes(1));
    expect(String(mocks.sucesso.mock.calls[0]?.[0])).toMatch(/uma venda só/);
  });

  it("mudar a forma de pagamento depois de uma falha mantém o pedido; se a venda já tinha entrado, avisa e não diz 'vendido'", async () => {
    mocks.purchase
      .mockRejectedValueOnce(new Error("rede caiu"))
      .mockResolvedValueOnce({ vendaAnteriorEntrou: true });
    await venderCom("10,00", "cash");
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
    const dialogo = await screen.findByRole("dialog");
    const forma = within(dialogo)
      .getAllByRole("combobox")
      .filter((c) => c.tagName === "SELECT")[1] as HTMLSelectElement;
    fireEvent.change(forma, { target: { value: "pix" } });
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: /confirmar venda/i }));
    });
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(2));
    const [primeira, segunda] = mocks.purchase.mock.calls.map((c) => c[0].data);
    expect(segunda.paymentMethod).toBe("pix");
    expect(segunda.pedidoId).toBe(primeira.pedidoId);
    // fecha a venda e mostra a lista: a próxima venda é outro pedido
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/já tinha entrado/);
    expect(mocks.sucesso).not.toHaveBeenCalled();
    cleanup();
    await venderCom("10,00", "pix");
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(3));
    expect(mocks.purchase.mock.calls[2]![0].data.pedidoId).not.toBe(primeira.pedidoId);
    expect(mocks.sucesso).toHaveBeenCalledWith("Pacote vendido");
  });

  it.each([
    ["saindo da tela", async () => PacotesVendidos],
    [
      "recarregando a página",
      async () => {
        // perde a memória do módulo: sobra o sessionStorage
        vi.resetModules();
        await import("@/routes/_authenticated/admin/pacotes-vendidos");
        return mocks.componentes.at(-1)!;
      },
    ],
  ])("sem resposta e %s: o mesmo pedido; o seguinte já é outro", async (_nome, voltar) => {
    mocks.purchase
      .mockRejectedValueOnce(new Error("rede caiu"))
      .mockResolvedValueOnce({ vendaAnteriorEntrou: false, jaVendido: true });
    await venderCom("10,00");
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    // só a chave fica no navegador
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/cli-1|pkg-1|Ana/);
    cleanup();
    const Tela = await voltar();
    await venderCom("10,00", "pix", Tela);
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledTimes(1));
    expect(String(mocks.sucesso.mock.calls[0]?.[0])).toMatch(/uma venda só/);
    cleanup();
    // dois pacotes iguais de propósito, para o mesmo cliente, continuam possíveis
    await venderCom("10,00", "pix", Tela);
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(3));
    const [a, b, c] = mocks.purchase.mock.calls.map((x) => x[0].data.pedidoId);
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it("vazio usa o preço padrão do pacote (sem pricePaidCents)", async () => {
    await venderCom("");
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
    expect(mocks.purchase.mock.calls[0]![0].data.pricePaidCents).toBeUndefined();
  });

  it("ambíguo ('1,234') não vende e explica o formato", async () => {
    await venderCom("1,234");
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/Preço pago: Use o formato/);
    expect(mocks.purchase).not.toHaveBeenCalled();
  });
});

describe("Pacotes vendidos: a lista", () => {
  it("'Usar sessão' abre a pergunta e não gasta nada; sem valor registrado, diz que não gera comissão", async () => {
    mocks.opcoes.mockResolvedValue({ profissionais: [], servicos: [] });
    mocks.venda = {
      ...VENDA_DA_GESTAO,
      pacotes: [{ ...VENDA_DA_GESTAO.pacotes[0]!, id: "pkg-5", name: "5 cortes", a_venda: false }],
    };
    mocks.vendidos = [
      {
        id: "cp-1",
        package_id: "pkg-5",
        status: "active",
        total_sessions: 5,
        sessions_used: 0,
        price_paid_cents: 0,
        purchased_at: "2026-12-01T12:00:00Z",
        expires_at: null,
        clients: { name: "Ana" },
      },
    ];
    render(<PacotesVendidos />);
    expect(await screen.findByText("Sem valor registrado: não gera comissão.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Usar sessão" }));
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo).toHaveTextContent("5 cortes, de Ana.");
    expect(await within(dialogo).findByText("Quem atendeu?")).toBeInTheDocument();
    expect(mocks.consume).not.toHaveBeenCalled();
  });

  it("a compra e o vencimento são os dias da loja (Manaus)", async () => {
    mocks.loja = { id: "shop-a", timezone: "America/Manaus" };
    mocks.vendidos = [
      {
        id: "v1",
        total_sessions: 10,
        sessions_used: 0,
        status: "active",
        purchased_at: "2026-12-02T03:30:00Z",
        expires_at: "2027-01-01T03:30:00Z",
        clients: { name: "Ana" },
        package_id: "pkg-1",
      },
    ];
    try {
      render(<PacotesVendidos />);
      expect(await screen.findByText(/Comprado em 01\/12\/2026, Vence 31\/12\/2026/)).toBeTruthy();
    } finally {
      mocks.loja = { id: "shop-a", timezone: "America/Sao_Paulo" };
      mocks.vendidos = [];
    }
  });
});

describe("Pacotes vendidos: a recepção", () => {
  beforeEach(() => {
    mocks.papel = "reception";
  });
  const RECEPCAO: VendaDePacotes = {
    ...VENDA_DA_GESTAO,
    preco_livre: false,
    pacotes: [
      ...VENDA_DA_GESTAO.pacotes,
      { ...VENDA_DA_GESTAO.pacotes[0]!, id: "pkg-0", name: "Cortesia", a_venda: false },
    ],
  };
  const vendido = {
    id: "cp-1",
    package_id: "pkg-0",
    status: "active",
    total_sessions: 5,
    sessions_used: 0,
    price_paid_cents: 5000,
    purchased_at: "2026-12-01T12:00:00Z",
    expires_at: null,
    clients: { name: "Ana" },
  };
  const abrirVenda = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /vender pacote/i }));
    const dialogo = await screen.findByRole("dialog");
    fireEvent.click(await within(dialogo).findByText("Ana"));
    const [pacote, forma] = within(dialogo)
      .getAllByRole("combobox")
      .filter((c) => c.tagName === "SELECT") as HTMLSelectElement[];
    fireEvent.change(pacote!, { target: { value: "pkg-1" } });
    fireEvent.change(forma!, { target: { value: "pix" } });
    return { dialogo, pacote: pacote! };
  };

  it("vende pelo preço que a tela mostrou, sem campo de preço e sem a cortesia na lista", async () => {
    mocks.venda = RECEPCAO;
    render(<PacotesVendidos />);
    const { dialogo, pacote } = await abrirVenda();
    expect(within(dialogo).queryByLabelText(/preço pago/i)).toBeNull();
    expect(dialogo).toHaveTextContent(/Valor da venda: R\$\s?500,00/);
    expect([...pacote.options].map((o) => o.value)).toEqual(["", "pkg-1"]);
    fireEvent.click(within(dialogo).getByRole("button", { name: /confirmar venda/i }));
    await waitFor(() => expect(mocks.purchase).toHaveBeenCalledTimes(1));
    expect(mocks.purchase.mock.calls[0]![0].data.pricePaidCents).toBe(50000);
  });

  it("o preço mudou no meio: a venda fica aberta e mostra o valor novo", async () => {
    mocks.venda = RECEPCAO;
    render(<PacotesVendidos />);
    const { dialogo } = await abrirVenda();
    mocks.venda = {
      ...RECEPCAO,
      pacotes: [{ ...VENDA_DA_GESTAO.pacotes[0]!, price_cents: 60000 }],
    };
    mocks.purchase.mockRejectedValueOnce(new Error("O preço deste pacote mudou."));
    fireEvent.click(within(dialogo).getByRole("button", { name: /confirmar venda/i }));
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveTextContent(/Valor da venda: R\$\s?600,00/),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("usa sessão, com o nome do pacote, mas não cancela nem muda a chave", async () => {
    mocks.venda = RECEPCAO;
    mocks.vendidos = [vendido];
    render(<PacotesVendidos />);
    expect(await screen.findByText("Cortesia")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Usar sessão" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText(/peça a quem é responsável/)).toBeInTheDocument();
  });

  it("com a chave desligada não aparece Vender pacote", async () => {
    mocks.venda = { ...RECEPCAO, recepcao_vende: false, pode_vender: false };
    mocks.vendidos = [vendido];
    render(<PacotesVendidos />);
    await screen.findByText("Cortesia");
    expect(screen.queryByRole("button", { name: /vender pacote/i })).toBeNull();
  });

  it("o botão Pagamento é só da gestão: o banco recusa a recepção", async () => {
    mocks.vendidos = [vendido];
    mocks.venda = RECEPCAO;
    const { unmount } = render(<PacotesVendidos />);
    await screen.findByText("Cortesia");
    expect(screen.queryByRole("button", { name: "Pagamento" })).toBeNull();
    unmount();
    mocks.papel = "manager";
    mocks.venda = VENDA_DA_GESTAO;
    render(<PacotesVendidos />);
    expect(await screen.findByRole("button", { name: "Pagamento" })).toBeTruthy();
    // cancelar o pago não: quem cancela é a dona ou a sócia
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
    expect(screen.getByText("Só a dona ou a sócia cancela pacote pago.")).toBeInTheDocument();
  });

  it("a dona desliga; se falhar, a chave fica como estava e o erro é dito", async () => {
    mocks.venda = { ...VENDA_DA_GESTAO, pode_mudar: true };
    mocks.definirRecepcao.mockRejectedValueOnce(new Error("Tente de novo."));
    render(<PacotesVendidos />);
    const chave = await screen.findByRole("switch");
    fireEvent.click(chave);
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    mocks.venda = { ...mocks.venda, recepcao_vende: false };
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() =>
      expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false"),
    );
    expect(mocks.definirRecepcao).toHaveBeenLastCalledWith({
      data: { shopId: "shop-a", ligada: false },
    });
  });
});
