import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Comandas: preço do item avulso e desconto manual lidos só com inteiros. Antes,
// parseFloat("1.234,56".replace(",", ".")) gravava R$ 1,23 e um desconto ilegível
// fechava a comanda SEM desconto, em silêncio.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  inserts: [] as Array<{ tabela: string; linha: Record<string, unknown> }>,
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  erro: vi.fn(),
  // comanda aberta servida pelo mock (R27: total_cents já é o líquido do desconto)
  comanda: { total_cents: 5000, discount_cents: 0 },
  // itens da comanda que não chegam (leitura pendurada)
  itensPendentes: false,
  // papel de quem usa a tela na loja ativa
  papel: "owner" as string,
  // status das comandas da lista e os filtros .in pedidos pela tela
  statusDaLista: "open" as string,
  filtrosDaLista: [] as Array<{ coluna: string; valores: unknown }>,
  // resposta por nome de RPC; sem entrada, a resposta padrão do fechamento
  respostas: {} as Record<string, { data: unknown; error: unknown }>,
  // escritas diretas em tabela (R28: a tela não pode fazer nenhuma)
  escritasDiretas: [] as string[],
  sucesso: vi.fn(),
  // erro devolvido pelo INSERT de item (null = sucesso)
  erroDoInsert: null as null | { code?: string; message: string },
  // serviços do cadastro e o preço de cadastro gravado no item da comanda
  servicos: [] as Array<{ id: string; name: string; price: number; preco_tipo: string }>,
  precoDeCadastro: null as number | null,
  profissionais: [] as Array<{ id: string; name: string }>,
  // a situação do caixa, uma por leitura; a última vale para as seguintes
  caixas: [] as Array<"aberto" | "fechado" | "falha" | "sem resposta">,
  aviso: vi.fn(),
  // produtos do estoque; e o produto do item da comanda (nulo = serviço)
  produtos: [] as Array<Record<string, unknown>>,
  produtoDoItem: null as string | null,
  // o serviço que a equipe incluiu, além do "Corte" do agendamento
  incluido: null as Record<string, unknown> | null,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "dona" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "shop-a" }, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, warning: mocks.aviso },
}));
// papel na loja ativa (R24): "reception" só lê as fechadas de hoje
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [{ kind: "admin", shopId: "shop-a", role: mocks.papel }],
    loading: false,
  }),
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
      if (nome === "brizu_pode_encerrar") return Promise.resolve({ data: true, error: null });
      if (nome === "brizu_turnos_do_caixa") {
        const caixa = mocks.caixas.length > 1 ? mocks.caixas.shift() : mocks.caixas[0];
        if (caixa === "sem resposta") return new Promise(() => {});
        if (caixa === "falha") return Promise.resolve({ data: null, error: { message: "rede" } });
        return Promise.resolve({
          data: { turnos: [{ aberto: caixa === "aberto" }] },
          error: null,
        });
      }
      mocks.rpcs.push({ nome, args });
      // resposta configurada para esta RPC (R28: abrir, cancelar, remover item)
      if (mocks.respostas[nome]) return Promise.resolve(mocks.respostas[nome]);
      return Promise.resolve({
        data: {
          ok: true,
          total_cents: 5000,
          discount_cents: 0,
          coupon_error: null,
          cash_linked: false,
          reason: null,
        },
        error: null,
      });
    },
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const resposta = () => {
        if (tabela === "comandas" && "id" in filtros) {
          return {
            data: {
              id: filtros.id,
              shop_id: "shop-a",
              status: "open",
              ...mocks.comanda,
              payment_method: null,
              opened_at: "2026-12-01T12:00:00Z",
              closed_at: null,
            },
            error: null,
          };
        }
        if (tabela === "comandas") {
          return {
            data: [
              {
                id: "comanda-1",
                status: mocks.statusDaLista,
                ...mocks.comanda,
                payment_method: null,
                opened_at: "2026-12-01T12:00:00Z",
                closed_at: null,
              },
            ],
            error: null,
          };
        }
        if (tabela === "comanda_items") {
          return {
            data: [
              {
                id: "item-1",
                kind: "service",
                name: "Corte",
                unit_price_cents: 5000,
                quantity: 1,
                total_cents: 5000,
                preco_cadastro_cents: mocks.precoDeCadastro,
                product_id: mocks.produtoDoItem,
                service_id: "corte",
                incluido_por: null,
                professional_id: null,
              },
              ...(mocks.incluido ? [mocks.incluido] : []),
            ],
            error: null,
          };
        }
        if (tabela === "products") return { data: mocks.produtos, error: null };
        if (tabela === "services") return { data: mocks.servicos, error: null };
        if (tabela === "professionals") return { data: mocks.profissionais, error: null };
        return { data: [], error: null };
      };
      const consulta = {
        select: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          filtros[coluna] = valor;
          return consulta;
        },
        in: (coluna: string, valores: unknown) => {
          if (tabela === "comandas") mocks.filtrosDaLista.push({ coluna, valores });
          return consulta;
        },
        // "Nova comanda" confere os atendimentos de hoje (nenhum, neste teste)
        gte: () => consulta,
        lt: () => consulta,
        order: () => consulta,
        limit: () => Promise.resolve(resposta()),
        single: () => Promise.resolve(resposta()),
        insert: (linha: Record<string, unknown>) => {
          mocks.inserts.push({ tabela, linha });
          if (tabela === "comandas") mocks.escritasDiretas.push("insert comandas");
          return Promise.resolve({ data: null, error: mocks.erroDoInsert });
        },
        update: () => {
          mocks.escritasDiretas.push(`update ${tabela}`);
          return consulta;
        },
        delete: () => {
          mocks.escritasDiretas.push(`delete ${tabela}`);
          return consulta;
        },
        then: (ok: (v: unknown) => unknown) =>
          tabela === "comanda_items" && mocks.itensPendentes
            ? new Promise(() => {})
            : Promise.resolve(resposta()).then(ok),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/admin/comandas");

function renderizar() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

/** O <select> da forma de pagamento (o que tem a opção "cash"). */
function selectDePagamento(): HTMLSelectElement {
  const todos = screen.getAllByRole("combobox") as HTMLSelectElement[];
  const s = todos.find((x) => Array.from(x.options).some((o) => o.value === "cash"));
  if (!s) throw new Error("select de pagamento não encontrado");
  return s;
}

beforeEach(() => {
  mocks.inserts = [];
  mocks.rpcs = [];
  mocks.erro.mockReset();
  mocks.comanda = { total_cents: 5000, discount_cents: 0 };
  mocks.itensPendentes = false;
  mocks.papel = "owner";
  mocks.statusDaLista = "open";
  mocks.filtrosDaLista = [];
  mocks.respostas = {};
  mocks.escritasDiretas = [];
  mocks.erroDoInsert = null;
  mocks.servicos = [];
  mocks.precoDeCadastro = null;
  mocks.profissionais = [];
  mocks.caixas = ["aberto"];
  mocks.aviso.mockReset();
  mocks.produtos = [];
  mocks.produtoDoItem = null;
  mocks.incluido = null;
  mocks.sucesso.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  // a tela nunca grava direto em comandas, nem apaga/atualiza item (R28)
  expect(mocks.escritasDiretas).toEqual([]);
});
afterEach(cleanup);

describe("Comandas: quem fez o serviço incluído", () => {
  const BARBA = {
    id: "item-2",
    kind: "service",
    name: "Barba",
    unit_price_cents: 3000,
    quantity: 1,
    total_cents: 3000,
    service_id: "barba",
    incluido_por: "dona",
    professional_id: null as string | null,
  };
  const fechar = async () => {
    renderizar();
    await screen.findByText("Barba");
    fireEvent.change(selectDePagamento(), { target: { value: "pix" } });
    fireEvent.click(screen.getByRole("button", { name: /^fechar comanda/i }));
  };
  const fechamentos = () => mocks.rpcs.filter((r) => r.nome === "dz23_close_comanda");

  it("sem dizer quem fez, pergunta antes; voltar não fecha, e fechar assim fecha", async () => {
    mocks.incluido = BARBA;
    await fechar();
    const aviso = await screen.findByRole("alertdialog", {
      name: "1 serviço sem dizer quem fez. Fechar assim?",
    });
    expect(fechamentos()).toHaveLength(0);
    fireEvent.click(within(aviso).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(fechamentos()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /^fechar comanda/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Fechar assim" }));
    await waitFor(() => expect(fechamentos()).toHaveLength(1));
  });

  it("em dinheiro com o caixa fechado, as duas perguntas aparecem, uma depois da outra", async () => {
    mocks.incluido = BARBA;
    mocks.caixas = ["fechado"];
    renderizar();
    await screen.findByText("Barba");
    fireEvent.change(selectDePagamento(), { target: { value: "cash" } });
    fireEvent.click(screen.getByRole("button", { name: /^fechar comanda/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Fechar assim" }));
    await screen.findByRole("dialog", { name: "O caixa está fechado" });
    expect(fechamentos()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Fechar assim mesmo" }));
    await waitFor(() => expect(fechamentos()).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("desconto ilegível: corrige primeiro, sem perguntar quem fez", async () => {
    mocks.incluido = BARBA;
    renderizar();
    await screen.findByText("Barba");
    fireEvent.change(screen.getByLabelText("Desconto R$"), { target: { value: "1,234" } });
    fireEvent.change(selectDePagamento(), { target: { value: "pix" } });
    fireEvent.click(screen.getByRole("button", { name: /^fechar comanda/i }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringMatching(/^Desconto: /)),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(fechamentos()).toHaveLength(0);
  });

  it("dito quem fez, fecha sem perguntar", async () => {
    mocks.incluido = { ...BARBA, professional_id: "bia" };
    await fechar();
    await waitFor(() => expect(fechamentos()).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("o mesmo serviço do agendamento, incluído de novo, leva o aviso de remover", async () => {
    mocks.incluido = { ...BARBA, service_id: "corte" };
    renderizar();
    expect(await screen.findByText(/Este serviço já veio do agendamento/)).toBeTruthy();
  });
});

describe("Comandas: dinheiro digitado", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,56", 123456],
    ["1234.56", 123456],
    ["R$ 1.234,56", 123456],
  ])("item avulso a %j grava %d centavos", async (digitado, centavos) => {
    renderizar();
    const nome = await screen.findByPlaceholderText("Item avulso (produto)");
    fireEvent.change(nome, { target: { value: "Pomada" } });
    fireEvent.change(screen.getByLabelText("Preço do item avulso (R$)"), {
      target: { value: digitado },
    });
    fireEvent.click(screen.getByRole("button", { name: /avulso/i }));
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]).toMatchObject({
      tabela: "comanda_items",
      linha: { unit_price_cents: centavos, total_cents: centavos },
    });
  });

  it("item avulso com preço ambíguo ('1,234') não entra na comanda", async () => {
    renderizar();
    const nome = await screen.findByPlaceholderText("Item avulso (produto)");
    fireEvent.change(nome, { target: { value: "Pomada" } });
    fireEvent.change(screen.getByLabelText("Preço do item avulso (R$)"), {
      target: { value: "1,234" },
    });
    expect(screen.getByText(/use o formato 1\.234,56/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /avulso/i }));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(mocks.inserts).toHaveLength(0);
  });

  it("desconto '1.234,56' vai ao fechamento como 123456 centavos", async () => {
    renderizar();
    const desconto = await screen.findByLabelText("Desconto R$");
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.change(selectDePagamento(), { target: { value: "pix" } });
    fireEvent.change(desconto, { target: { value: "1.234,56" } });
    fireEvent.click(screen.getByRole("button", { name: /fechar/i }));
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    expect(mocks.rpcs[0]).toMatchObject({
      nome: "dz23_close_comanda",
      args: { _discount_cents: 123456, _payment_method: "pix" },
    });
  });

  it("desconto ilegível não fecha a comanda sem desconto: avisa e não chama o servidor", async () => {
    renderizar();
    const desconto = await screen.findByLabelText("Desconto R$");
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.change(selectDePagamento(), { target: { value: "pix" } });
    fireEvent.change(desconto, { target: { value: "12abc" } });
    fireEvent.click(screen.getByRole("button", { name: /fechar/i }));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/^Desconto: Use o formato/);
    expect(mocks.rpcs).toHaveLength(0);
    // o botão volta a funcionar (não fica preso em "fechando")
    expect((screen.getByRole("button", { name: /fechar/i }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("Comandas: dinheiro com o caixa fechado (item 1.293)", () => {
  const FORA = "O dinheiro desta comanda não entrou na conferência do caixa.";
  const fechamentos = () => mocks.rpcs.filter((r) => r.nome === "dz23_close_comanda");
  async function fecharEm(forma: string, cupom?: string) {
    renderizar();
    await screen.findByLabelText("Desconto R$");
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.change(selectDePagamento(), { target: { value: forma } });
    if (cupom) fireEvent.change(screen.getByLabelText("Cupom"), { target: { value: cupom } });
    fireEvent.click(screen.getByRole("button", { name: /fechar comanda/i }));
  }

  it("avisa antes de fechar, e 'Fechar assim mesmo' fecha uma vez só", async () => {
    mocks.caixas = ["fechado"];
    await fecharEm("cash");
    const dialogo = await screen.findByRole("dialog", { name: "O caixa está fechado" });
    expect(dialogo.textContent).toContain("Este dinheiro não vai entrar na conferência do caixa.");
    expect(fechamentos()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Fechar assim mesmo" }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    expect(fechamentos()).toHaveLength(1);
    // quem já leu o aviso não o recebe de novo
    expect(mocks.aviso).not.toHaveBeenCalled();
  });

  it("desconto ilegível: corrige primeiro, sem falar do caixa", async () => {
    mocks.caixas = ["fechado"];
    renderizar();
    fireEvent.change(await screen.findByLabelText("Desconto R$"), { target: { value: "12abc" } });
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.change(selectDePagamento(), { target: { value: "cash" } });
    fireEvent.click(screen.getByRole("button", { name: /fechar comanda/i }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringMatching(/^Desconto: /)),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fechamentos()).toHaveLength(0);
  });

  it("'Abrir o caixa' abre ali mesmo, sem perder o que foi digitado, e não fecha sozinho", async () => {
    mocks.caixas = ["fechado", "aberto"];
    mocks.respostas.brizu_abrir_caixa = { data: { ok: true, id: "caixa-1" }, error: null };
    await fecharEm("cash");
    fireEvent.click(await screen.findByRole("button", { name: "Abrir o caixa" }));
    fireEvent.change(await screen.findByLabelText("Valor de abertura (R$)"), {
      target: { value: "100,00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Caixa aberto"));
    expect(mocks.rpcs.at(-1)).toMatchObject({
      nome: "brizu_abrir_caixa",
      args: { _shop_id: "shop-a", _abertura_cents: 10000 },
    });
    expect(fechamentos()).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(selectDePagamento().value).toBe("cash");
    fireEvent.click(screen.getByRole("button", { name: /fechar comanda/i }));
    await waitFor(() => expect(fechamentos()).toHaveLength(1));
  });

  it("com cupom a tela não sabe a conta, mas avisa do mesmo jeito", async () => {
    mocks.caixas = ["fechado"];
    await fecharEm("cash", "volta10");
    expect(await screen.findByRole("dialog", { name: "O caixa está fechado" })).toBeTruthy();
  });

  it("Pix não passa pelo caixa: fecha direto", async () => {
    mocks.caixas = ["fechado"];
    await fecharEm("pix");
    await waitFor(() => expect(fechamentos()).toHaveLength(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.aviso).not.toHaveBeenCalled();
  });

  it.each(["falha", "aberto"] as const)(
    "caixa %s na consulta e o dinheiro ficou fora: fecha e avisa depois",
    async (caixa) => {
      mocks.caixas = [caixa];
      await fecharEm("cash");
      await waitFor(() => expect(mocks.aviso).toHaveBeenCalledWith(FORA));
      expect(fechamentos()).toHaveLength(1);
    },
  );

  it("consulta sem resposta não segura o cliente no balcão", async () => {
    mocks.caixas = ["sem resposta"];
    await fecharEm("cash");
    await waitFor(() => expect(fechamentos()).toHaveLength(1), { timeout: 8000 });
    await waitFor(() => expect(mocks.aviso).toHaveBeenCalledWith(FORA));
  }, 15000);

  it("cupom que cobre tudo: não houve dinheiro, e não há aviso", async () => {
    mocks.respostas.dz23_close_comanda = {
      data: { ok: true, total_cents: 0, discount_cents: 5000, cash_linked: false },
      error: null,
    };
    await fecharEm("cash", "volta10");
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    expect(mocks.aviso).not.toHaveBeenCalled();
  });

  it("o valor digitado e abandonado não volta na abertura seguinte", async () => {
    mocks.caixas = ["fechado"];
    await fecharEm("cash");
    for (const digitar of [true, false]) {
      fireEvent.click(await screen.findByRole("button", { name: "Abrir o caixa" }));
      const campo = (await screen.findByLabelText("Valor de abertura (R$)")) as HTMLInputElement;
      if (!digitar) return expect(campo.value).toBe("");
      fireEvent.change(campo, { target: { value: "100,00" } });
      const dialogo = screen.getByRole("dialog", { name: "Abrir caixa" });
      fireEvent.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: /fechar comanda/i }));
    }
  });

  it("lançada no caixa: nenhum aviso", async () => {
    mocks.respostas.dz23_close_comanda = {
      data: { ok: true, total_cents: 5000, discount_cents: 0, cash_linked: true },
      error: null,
    };
    await fecharEm("cash");
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    expect(mocks.aviso).not.toHaveBeenCalled();
  });
});

describe("Comandas: produto do estoque (20261124003485)", () => {
  const POMADA = { id: "p1", name: "Pomada", price_cents: 3000, stock_qty: 0, unit: "un" };

  it("inclui com o vínculo do cadastro, a quantidade e o total", async () => {
    mocks.produtos = [POMADA, { ...POMADA, id: "p0", name: "Pomada de uso", price_cents: 0 }];
    renderizar();
    fireEvent.change(await screen.findByLabelText("Buscar produto do estoque"), {
      target: { value: "pomada" },
    });
    // preço zero é de uso, não de venda
    expect(screen.queryByText("Pomada de uso")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Pomada/ }));
    fireEvent.change(screen.getByLabelText("Quantidade"), { target: { value: "2" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Adicionar" })[1]);
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]).toMatchObject({
      tabela: "comanda_items",
      linha: { product_id: "p1", quantity: 2, unit_price_cents: 3000, total_cents: 6000 },
    });
  });

  it("sem estoque: avisa no item, fecha assim mesmo e diz que a gestão confere", async () => {
    mocks.produtos = [POMADA];
    mocks.produtoDoItem = "p1";
    renderizar();
    expect(await screen.findByText(/No estoque só há 0 un.*a gestão confere/)).toBeTruthy();
    fireEvent.change(selectDePagamento(), { target: { value: "pix" } });
    fireEvent.click(screen.getByRole("button", { name: /fechar/i }));
    await waitFor(() => expect(mocks.rpcs[0]?.nome).toBe("dz23_close_comanda"));
  });
});

describe("Comandas: mais de uma forma de pagamento e troco (20261124003465)", () => {
  const linhas = () => screen.getAllByLabelText(/^Valor da forma \d/) as HTMLInputElement[];
  const formas = () =>
    (screen.getAllByRole("combobox") as HTMLSelectElement[]).filter((x) =>
      Array.from(x.options).some((o) => o.value === "cash"),
    );
  async function dividir() {
    renderizar();
    await screen.findByLabelText("Desconto R$");
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "Dividir em mais de uma forma" }));
  }
  const parte = (i: number, forma: string, valor: string) => {
    fireEvent.change(formas()[i], { target: { value: forma } });
    fireEvent.change(linhas()[i], { target: { value: valor } });
  };
  const fechar = () => fireEvent.click(screen.getByRole("button", { name: /fechar comanda/i }));

  it("dinheiro e Pix somando o total: manda as duas, sem forma única", async () => {
    await dividir();
    parte(0, "cash", "30,00");
    expect(screen.getByText(/Falta distribuir R\$\s20,00/)).toBeTruthy();
    parte(1, "pix", "20,00");
    expect(screen.getByText("As formas somam o valor a receber.")).toBeTruthy();
    fechar();
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    expect(mocks.rpcs[0].args).toMatchObject({
      _payment_method: null,
      _formas: { cash: 3000, pix: 2000 },
    });
  });

  it("soma errada não sai da tela", async () => {
    await dividir();
    parte(0, "cash", "30,00");
    parte(1, "pix", "19,99");
    fechar();
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).toMatch(/Falta distribuir R\$\s0,01/);
    expect(mocks.rpcs).toHaveLength(0);
  });

  it("voltar para uma forma só fecha como sempre", async () => {
    await dividir();
    fireEvent.click(screen.getByRole("button", { name: "Usar uma forma só" }));
    fireEvent.change(selectDePagamento(), { target: { value: "pix" } });
    fechar();
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    expect(mocks.rpcs[0].args._payment_method).toBe("pix");
    expect(mocks.rpcs[0].args).not.toHaveProperty("_formas");
  });

  it("troco: mostra quanto devolver, não vai ao banco, e a menos não fecha", async () => {
    renderizar();
    await screen.findByLabelText("Desconto R$");
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    expect(screen.queryByLabelText("Recebido em dinheiro (R$)")).toBeNull();
    fireEvent.change(selectDePagamento(), { target: { value: "cash" } });
    const recebido = screen.getByLabelText("Recebido em dinheiro (R$)");
    fireEvent.change(recebido, { target: { value: "40,00" } });
    expect(screen.getByText(/Faltam R\$\s10,00 em dinheiro/)).toBeTruthy();
    fechar();
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(mocks.rpcs).toHaveLength(0);
    fireEvent.change(recebido, { target: { value: "100,00" } });
    expect(screen.getByText(/Troco: R\$\s50,00/)).toBeTruthy();
    fechar();
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    expect(JSON.stringify(mocks.rpcs[0].args)).not.toContain("10000");
  });

  it("o cupom muda a conta: a comanda não fecha, e a tela mostra quanto as formas têm de somar", async () => {
    mocks.respostas.dz23_close_comanda = {
      data: null,
      error: {
        code: "22023",
        message: "formas_nao_somam",
        details: '{"total_cents": 4500, "falta_cents": 4500, "cupom_erro": null}',
      },
    };
    await dividir();
    fireEvent.change(screen.getByLabelText("Cupom"), { target: { value: "volta10" } });
    parte(0, "cash", "30,00");
    parte(1, "pix", "20,00");
    fechar();
    expect(await screen.findByText(/As formas precisam somar R\$\s45,00/)).toBeTruthy();
    expect(screen.getByText(/R\$\s5,00 a mais/)).toBeTruthy();
  });
});

describe("Comandas: gorjeta (20261124003483)", () => {
  const seletores = () => screen.getAllByRole("combobox") as HTMLSelectElement[];
  const comOpcao = (valor: string) =>
    seletores().filter((s) => Array.from(s.options).some((o) => o.value === valor));
  const fechamento = () => mocks.rpcs.filter((r) => r.nome === "dz23_close_comanda");
  async function registrar(valor: string) {
    mocks.profissionais = [{ id: "ana", name: "Ana Prova" }];
    renderizar();
    await screen.findByRole("button", { name: /Fechar comanda \(/ });
    fireEvent.change(selectDePagamento(), { target: { value: "cash" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar gorjeta" }));
    await waitFor(() => expect(comOpcao("ana")).toHaveLength(1));
    // nada sugerido: valor vazio e, sem profissional no atendimento, ninguém escolhido
    expect(screen.getByLabelText("Valor da gorjeta 1 (R$)")).toHaveValue("");
    expect(comOpcao("ana")[0]).toHaveValue("");
    fireEvent.change(comOpcao("ana")[0], { target: { value: "ana" } });
    fireEvent.change(comOpcao("cash")[1], { target: { value: "cash" } });
    fireEvent.change(screen.getByLabelText("Valor da gorjeta 1 (R$)"), {
      target: { value: valor },
    });
  }

  it("sem gorjeta, o fechamento vai como sempre", async () => {
    renderizar();
    await screen.findByRole("button", { name: /Fechar comanda \(/ });
    fireEvent.change(selectDePagamento(), { target: { value: "pix" } });
    fireEvent.click(screen.getByRole("button", { name: /Fechar comanda \(/ }));
    await waitFor(() => expect(fechamento()).toHaveLength(1));
    expect(fechamento()[0].args).not.toHaveProperty("_gorjetas");
  });

  it("vai separada da conta, a tela mostra o total a cobrar e o troco desconta a gorjeta", async () => {
    await registrar("10,00");
    expect(
      screen.getByText(/Dinheiro: R\$\s60,00 \(R\$\s50,00 \+ R\$\s10,00 de gorjeta\)/),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Recebido em dinheiro (R$)"), {
      target: { value: "100" },
    });
    expect(await screen.findByText(/Troco: R\$\s40,00/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Fechar comanda \(R\$\s50,00\)/ }));
    await waitFor(() => expect(fechamento()).toHaveLength(1));
    expect(fechamento()[0].args).toMatchObject({
      _payment_method: "cash",
      _gorjetas: [{ profissional: "ana", forma: "cash", valor_cents: 1000 }],
    });
  });

  it("linha incompleta não fecha a comanda; tirar a linha fecha sem gorjeta", async () => {
    await registrar("");
    fireEvent.click(screen.getByRole("button", { name: /Fechar comanda \(/ }));
    expect(mocks.erro).toHaveBeenCalledWith(expect.stringMatching(/valor da gorjeta/));
    expect(fechamento()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Tirar a gorjeta 1" }));
    fireEvent.click(screen.getByRole("button", { name: /Fechar comanda \(/ }));
    await waitFor(() => expect(fechamento()).toHaveLength(1));
    expect(fechamento()[0].args).not.toHaveProperty("_gorjetas");
  });

  it.each([
    ["gorjeta_sem_caixa", /abra o caixa/],
    ["gorjeta_invalida", /confira o profissional/],
  ])("o banco desfaz o fechamento com %s: a tela diz o que fazer", async (message, frase) => {
    mocks.respostas.dz23_close_comanda = { data: null, error: { message } };
    await registrar("10,00");
    fireEvent.click(screen.getByRole("button", { name: /Fechar comanda \(/ }));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledWith(expect.stringMatching(frase)));
  });

  it("o banco recusa a gorjeta: a tela diz que a comanda não fechou", async () => {
    mocks.respostas.dz23_close_comanda = {
      data: { ok: false, reason: "gorjeta_invalida" },
      error: null,
    };
    await registrar("10,00");
    fireEvent.click(screen.getByRole("button", { name: /Fechar comanda \(/ }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringMatching(/comanda não foi fechada/)),
    );
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });
});

describe("Comandas: abrir, cancelar e remover item pelas RPCs (R28)", () => {
  it("Nova comanda abre pela RPC dz23_open_comanda", async () => {
    mocks.respostas.dz23_open_comanda = { data: { id: "nova-1", status: "open" }, error: null };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /nova comanda/i }));
    await waitFor(() =>
      expect(mocks.rpcs).toContainEqual({
        nome: "dz23_open_comanda",
        args: { _shop_id: "shop-a" },
      }),
    );
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("Nova comanda recusada (42501): frase em português, nunca o erro cru do banco", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.respostas.dz23_open_comanda = {
      data: null,
      error: { code: "42501", message: "permission denied for table comandas" },
    };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /nova comanda/i }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(
        "Você não tem permissão para abrir a comanda neste estabelecimento.",
      ),
    );
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).not.toMatch(/permission denied/);
  });

  it("a lixeira remove pela RPC dz23_remove_comanda_item, com loja e item", async () => {
    mocks.respostas.dz23_remove_comanda_item = {
      data: [{ ok: true, total_cents: 0, reason: null }],
      error: null,
    };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Remover Corte da comanda" }));
    await waitFor(() =>
      expect(mocks.rpcs).toContainEqual({
        nome: "dz23_remove_comanda_item",
        args: { _shop_id: "shop-a", _item_id: "item-1" },
      }),
    );
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("lixeira numa comanda que já fechou: avisa em português", async () => {
    mocks.respostas.dz23_remove_comanda_item = {
      data: [{ ok: false, total_cents: 0, reason: "comanda_nao_esta_aberta" }],
      error: null,
    };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Remover Corte da comanda" }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(
        "Esta comanda já não estava aberta. A lista foi atualizada.",
      ),
    );
  });

  it("Cancelar cancela pela RPC dz23_cancel_comanda e confirma", async () => {
    mocks.respostas.dz23_cancel_comanda = { data: [{ ok: true, reason: null }], error: null };
    renderizar();
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: /^cancelar$/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar comanda" }));
    await waitFor(() =>
      expect(mocks.rpcs).toContainEqual({
        nome: "dz23_cancel_comanda",
        args: { _shop_id: "shop-a", _comanda_id: "comanda-1" },
      }),
    );
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Comanda cancelada."));
  });

  it("item avulso recusado pelo banco: frase em português, nunca o erro cru", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.erroDoInsert = { code: "42501", message: "new row violates row-level security policy" };
    renderizar();
    fireEvent.change(await screen.findByPlaceholderText("Item avulso (produto)"), {
      target: { value: "Pomada" },
    });
    fireEvent.change(screen.getByLabelText("Preço do item avulso (R$)"), {
      target: { value: "10,00" },
    });
    fireEvent.click(screen.getByRole("button", { name: /avulso/i }));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(
        "Não foi possível incluir o item: sem permissão neste estabelecimento ou o estabelecimento está em modo somente leitura.",
      ),
    );
    expect(String(mocks.erro.mock.calls.at(-1)?.[0])).not.toMatch(/row-level|violates/);
  });

  it("Cancelar sem confirmar não chama nada", async () => {
    renderizar();
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: /^cancelar$/i }));
    // o diálogo diz o que será cancelado; "Voltar" desiste
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("sem cobrança");
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(mocks.rpcs.some((c) => c.nome === "dz23_cancel_comanda")).toBe(false);
  });

  it("Cancelar com falha técnica: frase em português, dentro do diálogo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.respostas.dz23_cancel_comanda = {
      data: null,
      error: { code: "08006", message: "connection failure" },
    };
    renderizar();
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: /^cancelar$/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar comanda" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível cancelar a comanda agora. Verifique a conexão e tente de novo.",
    );
    // a falha não fecha o diálogo e não vira aviso solto
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });
});

describe("Comandas: aba das fechadas por papel (R24)", () => {
  it("recepção: a aba diz 'Fechadas hoje' e explica que o histórico fica com a gestão", async () => {
    mocks.papel = "reception";
    renderizar();
    const aba = await screen.findByRole("tab", { name: "Fechadas hoje" });
    fireEvent.mouseDown(aba, { button: 0 });
    expect(
      await screen.findByText(/comandas fechadas hoje\. O histórico completo fica com a gestão/),
    ).toBeTruthy();
  });

  it("a aba das fechadas pede fechadas E canceladas; a cancelada aparece marcada", async () => {
    renderizar();
    const aba = await screen.findByRole("tab", { name: "Fechadas" });
    mocks.statusDaLista = "canceled";
    fireEvent.mouseDown(aba, { button: 0 });
    await waitFor(() =>
      expect(mocks.filtrosDaLista).toContainEqual({
        coluna: "status",
        valores: ["closed", "canceled"],
      }),
    );
    expect((await screen.findAllByText("Cancelada")).length).toBeGreaterThan(0);
    // a aba das abertas continua só com as abertas
    expect(mocks.filtrosDaLista[0]).toEqual({ coluna: "status", valores: ["open"] });
  });

  it("comanda cancelada: o detalhe não mostra valor nem preço de item (sem cobrança)", async () => {
    mocks.comanda = {
      total_cents: 4500,
      discount_cents: 0,
      status: "canceled",
    } as typeof mocks.comanda;
    renderizar();
    expect(await screen.findByText("Sem cobrança")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    expect(screen.getByText("1×, serviço")).toBeTruthy();
    expect(screen.queryByText(/R\$\s*\d/)).toBeNull();
  });

  it("dona: a aba é 'Fechadas', sem o aviso de hoje", async () => {
    renderizar();
    const aba = await screen.findByRole("tab", { name: "Fechadas" });
    fireEvent.mouseDown(aba, { button: 0 });
    await waitFor(() => expect(aba.getAttribute("data-state")).toBe("active"));
    expect(screen.queryByText(/histórico completo fica com a gestão/)).toBeNull();
    expect(screen.queryByRole("tab", { name: "Fechadas hoje" })).toBeNull();
  });
});

describe("Comandas: valor líquido sem descontar duas vezes (R27)", () => {
  // item de R$ 50,00 com desconto de R$ 5,00 gravado: o gatilho
  // refresh_open_comanda_total deixa total_cents = 4500 (já líquido)
  beforeEach(() => {
    mocks.comanda = { total_cents: 4500, discount_cents: 500 };
  });

  it("lista e cabeçalho mostram total_cents (R$ 45,00), nunca R$ 40,00", async () => {
    renderizar();
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    expect(screen.getAllByText(/R\$\s*45,00/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/R\$\s*40,00/)).toBeNull();
  });

  it("o botão prevê o que o fechamento grava: itens menos o desconto digitado", async () => {
    renderizar();
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    // o campo vem com o desconto gravado (R$ 5,00): 5000 - 500
    expect(screen.getByRole("button", { name: /^Fechar comanda \(R\$\s*45,00\)$/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Desconto R$"), { target: { value: "12,00" } });
    expect(screen.getByRole("button", { name: /^Fechar comanda \(R\$\s*38,00\)$/ })).toBeTruthy();
    // desconto maior que os itens: o banco limita ao subtotal (R$ 0,00)
    fireEvent.change(screen.getByLabelText("Desconto R$"), { target: { value: "90,00" } });
    expect(screen.getByRole("button", { name: /^Fechar comanda \(R\$\s*0,00\)$/ })).toBeTruthy();
  });

  it("itens ainda carregando: o botão não promete R$ 0,00", async () => {
    mocks.itensPendentes = true;
    renderizar();
    expect(await screen.findByRole("button", { name: /^Fechar comanda$/ })).toBeTruthy();
    expect(screen.queryByText(/R\$\s*0,00/)).toBeNull();
  });

  it("com cupom o botão não promete valor (o servidor calcula o desconto)", async () => {
    renderizar();
    await waitFor(() => expect(screen.getAllByText("Corte").length).toBeGreaterThan(0));
    fireEvent.change(screen.getByPlaceholderText("Ex.: VOLTA10"), { target: { value: "volta10" } });
    expect(screen.getByRole("button", { name: /^Fechar comanda$/ })).toBeTruthy();
  });
});

describe("Comandas: preço diferente do cadastro", () => {
  async function escolherOCorte(preco_tipo = "fixo") {
    mocks.servicos = [{ id: "corte", name: "Corte", price: 50, preco_tipo }];
    renderizar();
    const opcao = (await screen.findByRole("option", { name: /^Corte \(/ })) as HTMLOptionElement;
    fireEvent.change(opcao.closest("select")!, { target: { value: "corte" } });
    return screen.getByLabelText("Preço do serviço (R$)") as HTMLInputElement;
  }

  it("o serviço vem com o preço do cadastro, e sem mexer ele vai com esse preço", async () => {
    const preco = await escolherOCorte();
    expect(preco.value).toBe("50,00");
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]!.linha).toMatchObject({
      service_id: "corte",
      unit_price_cents: 5000,
      total_cents: 5000,
    });
  });

  it("o balcão cobra outro preço, e a tela não escolhe autor nem preço do cadastro", async () => {
    const preco = await escolherOCorte();
    fireEvent.change(preco, { target: { value: "35,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    const { linha } = mocks.inserts[0]!;
    expect(linha).toMatchObject({ unit_price_cents: 3500, total_cents: 3500 });
    expect(linha).not.toHaveProperty("incluido_por");
    expect(linha).not.toHaveProperty("preco_cadastro_cents");
  });

  it("sem preço fixo, o campo começa vazio e o valor final é digitado", async () => {
    const preco = await escolherOCorte("a_partir_de");
    expect(preco.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledTimes(1));
    expect(mocks.inserts).toHaveLength(0);
    fireEvent.change(preco, { target: { value: "80,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(mocks.inserts).toHaveLength(1));
    expect(mocks.inserts[0]!.linha).toMatchObject({ service_id: "corte", unit_price_cents: 8000 });
  });

  it("preço apagado ou ilegível não inclui o serviço", async () => {
    const preco = await escolherOCorte();
    for (const digitado of ["", "1,234"]) {
      fireEvent.change(preco, { target: { value: digitado } });
      fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    }
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledTimes(2));
    expect(mocks.inserts).toHaveLength(0);
  });

  it("o item mostra o preço do cadastro só quando é diferente do cobrado", async () => {
    mocks.precoDeCadastro = 6000;
    renderizar();
    expect(await screen.findByText(/no cadastro: R\$\s60,00/)).toBeTruthy();
    cleanup();
    mocks.precoDeCadastro = 5000;
    renderizar();
    await screen.findByRole("button", { name: "Remover Corte da comanda" });
    expect(screen.queryByText(/no cadastro/)).toBeNull();
  });

  it("a gestão abre a lista com item, valores e quem incluiu", async () => {
    mocks.respostas.brizu_precos_diferentes = {
      data: [
        {
          item_id: "i1",
          comanda_id: "comanda-1",
          quando: "2026-12-25T17:30:00Z",
          item: "Corte",
          quantidade: 2,
          cadastro_cents: 5000,
          cobrado_cents: 3500,
          quem: "Rita Prova",
        },
      ],
      error: null,
    };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Fora do cadastro" }));
    const janela = await screen.findByRole("dialog");
    await waitFor(() => expect(janela).toHaveTextContent("Rita Prova, 25/12/2026 às 14:30"));
    expect(janela).toHaveTextContent(/2× Corte/);
    expect(janela).toHaveTextContent(/R\$\s35,00Cadastro: R\$\s50,00/);
  });

  it("o item avulso aparece marcado, com quem adicionou, e o filtro é pedido ao banco", async () => {
    const avulso = {
      item_id: "i2",
      comanda_id: "comanda-1",
      quando: "2026-12-25T17:30:00Z",
      item: "Corte por fora",
      quantidade: 1,
      cadastro_cents: null,
      cobrado_cents: 1000,
      quem: "Rita Prova",
    };
    mocks.respostas.brizu_precos_diferentes = { data: [avulso], error: null };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Fora do cadastro" }));
    const linha = (await screen.findByText("Corte por fora")).closest("li")!;
    expect(linha).toHaveTextContent(/Rita Prova.*R\$\s10,00Item avulso$/);
    expect(linha).not.toHaveTextContent("Cadastro:");
    expect(mocks.rpcs.at(-1)).toEqual({
      nome: "brizu_precos_diferentes",
      args: { _shop_id: "shop-a" },
    });

    for (const [nome, tipo] of [
      ["Item avulso", "avulso"],
      ["Preço mudado", "preco"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: nome }));
      await waitFor(() =>
        expect(mocks.rpcs.at(-1)).toEqual({
          nome: "brizu_precos_diferentes",
          args: { _shop_id: "shop-a", _tipo: tipo },
        }),
      );
      expect(screen.getByRole("button", { name: nome })).toHaveAttribute("aria-pressed", "true");
    }
    expect(screen.getByRole("button", { name: "Todos" })).toHaveAttribute("aria-pressed", "false");
  });

  it("página cheia oferece mais, e a seguinte começa depois do último item recebido", async () => {
    const item = (n: number) => ({
      item_id: `i${n}`,
      comanda_id: "comanda-1",
      quando: `2026-12-25T17:30:00.${String(1000 - n).padStart(6, "0")}+00:00`,
      item: `Corte ${n}`,
      quantidade: 1,
      cadastro_cents: 5000,
      cobrado_cents: 3500,
      quem: null,
    });
    const pagina = Array.from({ length: 100 }, (_, i) => item(i + 1));
    mocks.respostas.brizu_precos_diferentes = { data: pagina, error: null };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Fora do cadastro" }));
    const mais = await screen.findByRole("button", { name: "Mostrar mais" });
    mocks.respostas.brizu_precos_diferentes = { data: [item(101)], error: null };
    fireEvent.click(mais);
    expect(await screen.findByText("Corte 101")).toBeTruthy();
    expect(screen.getByText("Corte 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mostrar mais" })).toBeNull();
    expect(mocks.rpcs.at(-1)).toEqual({
      nome: "brizu_precos_diferentes",
      args: { _shop_id: "shop-a", _antes_de: pagina[99]!.quando, _antes_id: "i100" },
    });
  });

  it("lista vazia e leitura que falha não se confundem", async () => {
    mocks.respostas.brizu_precos_diferentes = { data: null, error: { message: "falhou" } };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Fora do cadastro" }));
    expect(await screen.findByText("Não foi possível carregar a lista.")).toBeTruthy();
    mocks.respostas.brizu_precos_diferentes = { data: [], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Nenhum item fora do cadastro.")).toBeTruthy();
  });

  it("a recepção cobra outro preço, mas não vê a lista", async () => {
    mocks.papel = "reception";
    await escolherOCorte();
    expect(screen.queryByRole("button", { name: "Fora do cadastro" })).toBeNull();
  });
});

describe("devolver ao cliente", () => {
  it("a comanda fechada pergunta ao banco pelas devoluções dela; a aberta não", async () => {
    const devolucoes = { data: null, error: { message: "falhou" } };
    mocks.respostas.brizu_devolucoes_da_comanda = devolucoes;
    renderizar();
    await screen.findByRole("button", { name: "Remover Corte da comanda" });
    expect(mocks.rpcs.some((r) => r.nome === "brizu_devolucoes_da_comanda")).toBe(false);
    cleanup();

    Object.assign(mocks.comanda, { status: "closed", pago_online_cents: 0 });
    try {
      renderizar();
      await screen.findByText("Não foi possível carregar as devoluções desta comanda.");
      expect(mocks.rpcs.at(-1)).toEqual({
        nome: "brizu_devolucoes_da_comanda",
        args: { _comanda_id: "comanda-1" },
      });
    } finally {
      Object.assign(mocks.comanda, { status: "open" });
    }
  });
});
