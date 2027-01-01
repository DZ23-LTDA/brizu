import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  redeem: vi.fn(),
  setTier: vi.fn(),
  create: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
  resgates: [] as unknown[],
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toastOk, error: mocks.toastErro } }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "shop-a", timezone: "America/Manaus" }, loading: false }),
}));
vi.mock("@/lib/clientes/loyalty.functions", () => ({
  redeemReward: "redeemReward",
  listRedemptions: "listRedemptions",
  createLoyaltyReward: "createLoyaltyReward",
  setRewardMinTier: "setRewardMinTier",
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (nome: string) =>
    nome === "redeemReward"
      ? mocks.redeem
      : nome === "setRewardMinTier"
        ? mocks.setTier
        : nome === "createLoyaltyReward"
          ? mocks.create
          : nome === "listRedemptions"
            ? () => Promise.resolve(mocks.resgates)
            : vi.fn(),
}));

// Select do Radix no jsdom é difícil de operar: aqui vira um <select> nativo.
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
    disabled,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    children: ReactNode;
    disabled?: boolean;
  }) => {
    let rotulo = "";
    Children.forEach(children, (f) => {
      if (isValidElement(f) && (f.props as { "aria-label"?: string })["aria-label"]) {
        rotulo = (f.props as { "aria-label": string })["aria-label"];
      }
    });
    return (
      <select
        aria-label={rotulo}
        value={value ?? ""}
        disabled={disabled}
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
  };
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

const AGENDAMENTO = {
  id: "ag-1",
  starts_at: "2026-12-10T13:00:00Z",
  service_id: "srv-1",
  price: 50,
  services: { name: "Corte" },
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // 3661: a conta de fidelidade do cliente (com o contato) vem por brizu_contas_de_fidelidade
    rpc: (nome: string) =>
      Promise.resolve(
        nome === "brizu_contas_de_fidelidade"
          ? {
              data: [
                {
                  client_id: "cli-1",
                  conta_id: "acc-1",
                  name: "Ana",
                  phone: null,
                  points: 500,
                  cashback_cents: 0,
                  tier: "silver",
                },
              ],
              error: null,
            }
          : { data: null, error: null },
      ),
    from: (tabela: string) => {
      const resposta = () =>
        tabela === "loyalty_accounts"
          ? {
              data: [
                {
                  id: "acc-1",
                  points: 500,
                  cashback_cents: 0,
                  tier: "silver",
                  client_id: "cli-1",
                  clients: { name: "Ana", phone: null },
                },
              ],
              error: null,
            }
          : tabela === "loyalty_rewards"
            ? {
                data: [
                  {
                    id: "rw-desc",
                    name: "Desconto 10%",
                    description: null,
                    cost_points: 100,
                    min_tier: "gold",
                    kind: "discount",
                    service_id: null,
                    active: true,
                  },
                  {
                    id: "rw-prod",
                    name: "Pomada",
                    description: null,
                    cost_points: 50,
                    min_tier: "bronze",
                    kind: "product",
                    service_id: null,
                    active: true,
                  },
                ],
                error: null,
              }
            : { data: [AGENDAMENTO], error: null };
      const q = {
        select: () => q,
        eq: () => q,
        filter: () => q,
        in: () => q,
        gt: () => q,
        order: () => q,
        limit: () => Promise.resolve(resposta()),
        then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
          Promise.resolve(resposta()).then(ok, falha),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/fidelidade");

function montar() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

// as abas do Radix renderizam só o conteúdo ativo: troca de aba pelo teclado/click
function abrirAba(nome: RegExp) {
  const aba = screen.getByRole("tab", { name: nome });
  fireEvent.mouseDown(aba);
  fireEvent.click(aba);
}

// espera a lista carregar antes de escolher (as consultas são assíncronas)
async function escolher(rotulo: string, valor: string) {
  const campo = (await screen.findByLabelText(rotulo)) as HTMLSelectElement;
  await waitFor(() => expect(Array.from(campo.options).some((o) => o.value === valor)).toBe(true));
  fireEvent.change(campo, { target: { value: valor } });
}

// o cliente é escolhido na busca (lista de comandos), não num seletor
async function escolherCliente() {
  fireEvent.click(await screen.findByRole("option", { name: /^Ana/ }));
}

beforeEach(() => {
  // o campo de busca (cmdk) usa o que o jsdom não tem
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  mocks.resgates = [];
  mocks.redeem.mockReset();
  mocks.setTier.mockReset();
  mocks.create.mockReset();
  mocks.toastErro.mockReset();
});
afterEach(cleanup);

describe("Fidelidade: nível mínimo, recusa por nível e agendamento", () => {
  it("recompensa acima de Bronze: aviso franco e ação para liberar a todos (o dado só muda se a dona pedir)", async () => {
    mocks.setTier.mockResolvedValue({ ok: true });
    montar();
    abrirAba(/recompensas/i);
    expect(
      await screen.findByText(
        /A partir do nível Ouro: só quem já tem esse nível gravado alcança\. Os níveis ainda não sobem sozinhos\./,
      ),
    ).toBeTruthy();
    // não há mais seletor para escolher um nível que não sobe sozinho
    expect(screen.queryByLabelText(/nível mínimo de/i)).toBeNull();
    expect(mocks.setTier).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Liberar para todos os clientes: Desconto 10% (nível Bronze)",
      }),
    );
    // confirmação antes de gravar: desistir não muda nada
    const caixa = await screen.findByRole("alertdialog");
    expect(within(caixa).getByText(/passa de Ouro para Bronze/)).toBeTruthy();
    fireEvent.click(within(caixa).getByRole("button", { name: "Manter como está" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.setTier).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Liberar para todos os clientes: Desconto 10% (nível Bronze)",
      }),
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Liberar para todos",
      }),
    );
    await waitFor(() =>
      expect(mocks.setTier).toHaveBeenCalledWith({
        data: { shopId: "shop-a", rewardId: "rw-desc", minTier: "bronze" },
      }),
    );
  });

  it("criar recompensa não oferece nível acima de Bronze e diz por quê", async () => {
    mocks.create.mockResolvedValue({ ok: true, id: "nova" });
    montar();
    abrirAba(/recompensas/i);
    expect(
      await screen.findByText(
        "Os níveis ainda não sobem sozinhos. Por enquanto, toda recompensa vale para todos os clientes.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/nível mínimo da nova recompensa/i)).toBeNull();
    expect(screen.queryByText(/em breve/i)).toBeNull();
    await escolher("Tipo da nova recompensa", "product");
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Pomada" } });
    fireEvent.click(screen.getByRole("button", { name: /adicionar/i }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create.mock.calls[0]![0].data.minTier).toBe("bronze");
  });

  it("recusa por nível aparece em frase, não no texto técnico", async () => {
    mocks.redeem.mockRejectedValue(new Error("nível insuficiente: silver, necessário gold"));
    montar();
    abrirAba(/resgates/i);
    await escolherCliente();
    await escolher("Recompensa", "rw-prod");
    fireEvent.click(screen.getByRole("button", { name: /resgatar/i }));
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "Esta recompensa é a partir do nível Ouro, e o cliente está no nível Prata.",
      ),
    );
  });

  it("desconto só resgata com um agendamento escolhido, que vai ao servidor", async () => {
    mocks.redeem.mockResolvedValue({ ok: true, redemptionId: "r1", appliedValueCents: 500 });
    montar();
    abrirAba(/resgates/i);
    await escolherCliente();
    await escolher("Recompensa", "rw-desc");
    const botao = screen.getByRole("button", { name: /resgatar/i }) as HTMLButtonElement;
    // sem agendamento escolhido o botão não libera
    expect(botao.disabled).toBe(true);
    await escolher("Agendamento", "ag-1");
    expect(within(screen.getByLabelText("Agendamento")).getByText(/corte/i)).toBeTruthy();
    expect(botao.disabled).toBe(false);
    fireEvent.click(botao);
    await waitFor(() => expect(mocks.redeem).toHaveBeenCalledTimes(1));
    expect(mocks.redeem.mock.calls[0][0].data).toMatchObject({
      shopId: "shop-a",
      clientId: "cli-1",
      rewardId: "rw-desc",
      appointmentId: "ag-1",
    });
  });

  it("loja de Manaus: o horário e o resgate saem na hora de lá", async () => {
    mocks.resgates = [
      {
        id: "r9",
        created_at: "2026-12-01T03:30:00Z",
        points_spent: 50,
        reward: { name: "Pomada" },
        client: { name: "Ana" },
      },
    ];
    montar();
    abrirAba(/resgates/i);
    // 23:30 de 30/11 em Manaus; em Brasília já é 01/12
    expect(await screen.findByText("Ana, 30/11/2026, 23:30")).toBeTruthy();
    await escolherCliente();
    await escolher("Recompensa", "rw-desc");
    await escolher("Agendamento", "ag-1");
    expect(
      within(screen.getByLabelText("Agendamento")).getByText("10/12/2026, 09:00, Corte"),
    ).toBeTruthy();
  });

  it("produto não pede agendamento e não manda appointmentId", async () => {
    mocks.redeem.mockResolvedValue({ ok: true, redemptionId: "r2", appliedValueCents: 0 });
    montar();
    abrirAba(/resgates/i);
    await escolherCliente();
    await escolher("Recompensa", "rw-prod");
    expect(screen.queryByLabelText("Agendamento")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /resgatar/i }));
    await waitFor(() => expect(mocks.redeem).toHaveBeenCalledTimes(1));
    expect(mocks.redeem.mock.calls[0][0].data.appointmentId).toBeUndefined();
  });
  it("trocar de tipo não carrega o cashback do tipo anterior", async () => {
    mocks.create.mockResolvedValue({ ok: true, id: "nova" });
    montar();
    abrirAba(/recompensas/i);
    await escolher("Tipo da nova recompensa", "cashback");
    fireEvent.change(screen.getByLabelText(/valor de cashback/i), { target: { value: "10" } });
    await escolher("Tipo da nova recompensa", "product");
    expect((screen.getByLabelText(/custo em cashback/i) as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Pomada" } });
    fireEvent.click(screen.getByRole("button", { name: /adicionar/i }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      kind: "product",
      name: "Pomada",
      costCashbackCents: 0,
      costPoints: 100,
    });
  });
  it("depois de criar, o formulário volta ao estado inicial (nada herdado)", async () => {
    mocks.create.mockResolvedValue({ ok: true, id: "nova" });
    montar();
    abrirAba(/recompensas/i);
    await escolher("Tipo da nova recompensa", "product");
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Pomada" } });
    fireEvent.change(screen.getByLabelText("Custo (pts)"), { target: { value: "777" } });
    fireEvent.click(screen.getByRole("button", { name: /adicionar/i }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect((screen.getByLabelText("Custo (pts)") as HTMLInputElement).value).toBe("100"),
    );
    expect((screen.getByLabelText("Tipo da nova recompensa") as HTMLSelectElement).value).toBe(
      "discount",
    );
    expect((screen.getByLabelText("Nome") as HTMLInputElement).value).toBe("");
  });

  it("no tipo cashback o custo em pontos não aparece (e vai zero)", async () => {
    mocks.create.mockResolvedValue({ ok: true, id: "nova" });
    montar();
    abrirAba(/recompensas/i);
    await escolher("Tipo da nova recompensa", "cashback");
    expect(screen.queryByLabelText("Custo (pts)")).toBeNull();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "R$ 20 de volta" } });
    fireEvent.change(screen.getByLabelText(/valor de cashback/i), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: /adicionar/i }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      kind: "cashback",
      costPoints: 0,
      costCashbackCents: 2000,
    });
  });
  it("cashback com milhar ('R$ 1.234,56') vai ao servidor como 123456 centavos", async () => {
    mocks.create.mockResolvedValue({ ok: true, id: "nova" });
    montar();
    abrirAba(/recompensas/i);
    await escolher("Tipo da nova recompensa", "cashback");
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Volta grande" } });
    fireEvent.change(screen.getByLabelText(/valor de cashback/i), {
      target: { value: "R$ 1.234,56" },
    });
    fireEvent.click(screen.getByRole("button", { name: /adicionar/i }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      kind: "cashback",
      costCashbackCents: 123456,
    });
  });

  it("valor ambíguo ('1,234') trava o botão e explica o formato; nada vai ao servidor", async () => {
    montar();
    abrirAba(/recompensas/i);
    await escolher("Tipo da nova recompensa", "product");
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Pomada" } });
    const campo = screen.getByLabelText(/custo em cashback/i);
    fireEvent.change(campo, { target: { value: "1,234" } });
    const adicionar = screen.getByRole("button", { name: /adicionar/i }) as HTMLButtonElement;
    expect(adicionar.disabled).toBe(true);
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(/use o formato 1\.234,56/i)).toBeTruthy();
    fireEvent.click(adicionar);
    expect(mocks.create).not.toHaveBeenCalled();
    // acima do teto do servidor (R$ 1.000.000,00) também trava
    fireEvent.change(campo, { target: { value: "1.000.000,01" } });
    expect(adicionar.disabled).toBe(true);
    fireEvent.change(campo, { target: { value: "1.000.000,00" } });
    expect(adicionar.disabled).toBe(false);
    // corrigido, libera
    fireEvent.change(campo, { target: { value: "1.234" } });
    expect(adicionar.disabled).toBe(false);
  });

  it("criar recompensa: retry usa a mesma chave; depois do sucesso, chave nova", async () => {
    mocks.create
      .mockRejectedValueOnce(new Error("falha de rede"))
      .mockResolvedValueOnce({ ok: true, id: "nova", repetida: false })
      .mockResolvedValueOnce({ ok: true, id: "outra", repetida: false });
    montar();
    abrirAba(/recompensas/i);
    await escolher("Tipo da nova recompensa", "product");
    const nome = screen.getByLabelText("Nome");
    fireEvent.change(nome, { target: { value: "Pomada" } });
    const adicionar = screen.getByRole("button", { name: /adicionar/i });
    fireEvent.click(adicionar);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((adicionar as HTMLButtonElement).disabled).toBe(false));
    // retry da MESMA intenção (resposta perdida): mesma chave
    fireEvent.click(adicionar);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    const k1 = mocks.create.mock.calls[0][0].data.idempotencyKey;
    const k2 = mocks.create.mock.calls[1][0].data.idempotencyKey;
    expect(k1).toBeTruthy();
    expect(k2).toBe(k1);
    // depois do sucesso, a próxima recompensa é outra intenção
    await waitFor(() => expect((screen.getByLabelText("Nome") as HTMLInputElement).value).toBe(""));
    await escolher("Tipo da nova recompensa", "product");
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Shampoo" } });
    fireEvent.click(screen.getByRole("button", { name: /adicionar/i }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(3));
    expect(mocks.create.mock.calls[2][0].data.idempotencyKey).not.toBe(k1);
  });
});
