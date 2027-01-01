import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Quem já pagou o sinal pelo site não paga de novo na comanda: a tela mostra o total, o pago online e o
// que falta, e manda ao banco o valor que mostrou (migração 20261124003149).

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  comanda: {} as Record<string, unknown>,
  itens: [] as Array<{ kind: string; total: number; incluido_por?: string }>,
  online: null as unknown,
  fechar: vi.fn(),
  segurar: Promise.resolve(),
  podeEncerrar: { data: true, error: null } as { data: boolean | null; error: unknown },
  leituras: 0,
  /** quem cobre a comanda sem item; ausente = não respondeu nada sobre isso */
  coberta: undefined as undefined | null | "clube" | "pacote" | "falha",
  erro: vi.fn(),
  aviso: vi.fn(),
  sucesso: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "rec" } }) }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "loja" }, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, warning: mocks.aviso, info: vi.fn() },
}));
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
// o comprovante da equipe tem teste próprio (comprovante-da-equipe.test.tsx)
vi.mock("@/components/agenda/comprovante-da-equipe", () => ({ ComprovanteDaEquipe: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_servico_do_clube_na_comanda")
        return Promise.resolve({ data: null, error: null });
      if (nome === "brizu_pago_online_da_comanda") {
        mocks.leituras += 1;
        return mocks.segurar.then(() => mocks.online);
      }
      if (nome === "brizu_pode_encerrar") return Promise.resolve(mocks.podeEncerrar);
      if (nome === "brizu_devolucoes_da_comanda" && mocks.coberta !== undefined) {
        return mocks.coberta === "falha"
          ? Promise.resolve({ data: null, error: { message: "rede" } })
          : Promise.resolve({
              data: { devolucoes: [], formas: [], coberta_por: mocks.coberta },
              error: null,
            });
      }
      if (nome === "brizu_turnos_do_caixa") {
        return Promise.resolve({ data: { turnos: [{ aberto: true }] }, error: null });
      }
      return Promise.resolve(mocks.fechar(nome, args));
    },
    from: (tabela: string) => {
      const comanda = { id: "com-1", opened_at: "2026-12-01T12:00:00Z", ...mocks.comanda };
      const dados = () =>
        tabela === "comandas"
          ? [comanda]
          : tabela === "comanda_items"
            ? mocks.itens.map((i, n) => ({
                id: `item-${n}`,
                kind: i.kind,
                name: `Item ${n}`,
                unit_price_cents: i.total,
                quantity: 1,
                total_cents: i.total,
                incluido_por: i.incluido_por ?? null,
                professional_id: null,
              }))
            : [];
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        order: () => q,
        limit: () => Promise.resolve({ data: dados(), error: null }),
        single: () => Promise.resolve({ data: comanda, error: null }),
        then: (ok: (v: unknown) => unknown) =>
          Promise.resolve({ data: dados(), error: null }).then(ok),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/comandas");

function abrir(ramos: string[] = []) {
  const Tela = mocks.componente!;
  render(
    <RamosDaTelaProvider value={ramos}>
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: 1, retryDelay: 0, refetchOnReconnect: true } },
          })
        }
      >
        <Tela />
      </QueryClientProvider>
    </RamosDaTelaProvider>,
  );
}
const pago = (centavos: number, contestado = false, perdida = false) => ({
  data: [{ pago_cents: centavos, contestado, perdida }],
  error: null,
});
const fechou = (mais: Record<string, unknown> = {}) => ({
  data: [
    {
      ok: true,
      total_cents: 5000,
      discount_cents: 0,
      coupon_error: null,
      cash_linked: true,
      reason: null,
      pago_online_cents: 2000,
      sobra_online_cents: 0,
      ...mais,
    },
  ],
  error: null,
});
const conta = async () => {
  const dl = (await screen.findByText("Falta receber")).closest("dl")!;
  return (dl.textContent ?? "").replace(/\s/g, " ");
};
const selectDePagamento = () =>
  (screen.getAllByRole("combobox") as HTMLSelectElement[]).find((x) =>
    Array.from(x.options).some((o) => o.value === "cash"),
  );
const botaoFechar = (nome: RegExp) =>
  screen.findByRole("button", { name: nome }) as Promise<HTMLButtonElement>;

beforeEach(() => {
  mocks.comanda = {
    status: "open",
    total_cents: 5000,
    discount_cents: 0,
    payment_method: null,
    appointment_id: "ag-1",
    pago_online_cents: 0,
  };
  mocks.itens = [{ kind: "service", total: 5000 }];
  mocks.online = pago(2000);
  mocks.leituras = 0;
  mocks.coberta = undefined;
  mocks.segurar = Promise.resolve();
  mocks.podeEncerrar = { data: true, error: null };
  mocks.fechar.mockReset().mockReturnValue(fechou());
  mocks.erro.mockReset();
  mocks.aviso.mockReset();
  mocks.sucesso.mockReset();
});
afterEach(cleanup);

describe("Comanda sem cobrança: clube e pacote (item 1.297)", () => {
  const concluir = () => screen.findByRole("button", { name: "Concluir sem cobrança" });
  beforeEach(() => {
    mocks.itens = [];
    mocks.online = pago(0);
    mocks.comanda = { ...mocks.comanda, total_cents: 0 };
    mocks.fechar.mockReturnValue(fechou({ total_cents: 0, cash_linked: false }));
  });

  it.each([
    ["clube", "O clube do cliente já cobre este atendimento. Nada a receber."],
    ["pacote", "O pacote do cliente já cobre este atendimento. Nada a receber."],
  ] as const)("%s: diz quem cobre, não pede forma e conclui", async (coberta, frase) => {
    mocks.coberta = coberta;
    abrir();
    const botao = await concluir();
    expect(screen.getByText(frase)).toBeTruthy();
    expect(selectDePagamento()).toBeUndefined();
    expect(screen.queryByLabelText("Desconto R$")).toBeNull();
    expect(screen.queryByLabelText("Cupom")).toBeNull();
    fireEvent.click(botao);
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith("Comanda concluída sem cobrança."),
    );
    const fechamentos = mocks.fechar.mock.calls.filter(([nome]) => nome === "dz23_close_comanda");
    expect(fechamentos).toHaveLength(1);
    expect(fechamentos[0]![1]).toMatchObject({
      _payment_method: null,
      _discount_cents: 0,
      _coupon_code: null,
    });
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it.each([
    ["clinica", "paciente"],
    ["academia", "aluno"],
  ] as const)("quem cobre usa a palavra do ramo (%s)", async (ramo, pessoa) => {
    mocks.coberta = "pacote";
    abrir([ramo]);
    await concluir();
    expect(
      screen.getByText(`O pacote do ${pessoa} já cobre este atendimento. Nada a receber.`),
    ).toBeTruthy();
  });

  it.each([[null], ["falha"]] as const)(
    "ninguém cobre, ou a leitura falha (%s): a de sempre",
    async (c) => {
      mocks.coberta = c;
      abrir();
      await botaoFechar(/fechar comanda/i);
      await waitFor(() => expect(selectDePagamento()).toBeTruthy());
      expect(screen.queryByRole("button", { name: "Concluir sem cobrança" })).toBeNull();
    },
  );

  it("coberta, com um serviço de R$ 0,00 incluído: pergunta quem fez, e responder conclui sem forma nem caixa", async () => {
    mocks.coberta = "clube";
    mocks.itens = [{ kind: "service", total: 0, incluido_por: "rec" }];
    abrir();
    fireEvent.click(await concluir());
    const aviso = await screen.findByRole("alertdialog", {
      name: "1 serviço sem dizer quem fez. Fechar assim?",
    });
    const fechamentos = () =>
      mocks.fechar.mock.calls.filter(([nome]) => nome === "dz23_close_comanda");
    expect(fechamentos()).toHaveLength(0);
    fireEvent.click(within(aviso).getByRole("button", { name: "Fechar assim" }));
    await waitFor(() =>
      expect(mocks.sucesso).toHaveBeenCalledWith("Comanda concluída sem cobrança."),
    );
    expect(fechamentos()).toHaveLength(1);
    expect(fechamentos()[0]![1]).toMatchObject({ _payment_method: null, _discount_cents: 0 });
  });

  it("com o item de um acompanhante, cobra como sempre", async () => {
    mocks.coberta = "clube";
    mocks.itens = [{ kind: "service", total: 3000 }];
    abrir();
    await botaoFechar(/fechar comanda/i);
    expect(selectDePagamento()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Concluir sem cobrança" })).toBeNull();
  });

  it("entrou um item no meio: o banco recusa, e a tela relê para cobrar", async () => {
    mocks.coberta = "clube";
    mocks.fechar.mockReturnValue(fechou({ ok: false, reason: "forma_de_pagamento_invalida" }));
    abrir();
    fireEvent.click(await concluir());
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith("A comanda mudou. Confira o que falta receber."),
    );
  });
});

describe("Comanda: o que já foi pago online", () => {
  it("mostra total, pago e falta, e fecha mandando o que mostrou", async () => {
    abrir();
    expect(await conta()).toBe("TotalR$ 50,00Pago onlineR$ 20,00Falta receberR$ 30,00");
    fireEvent.change(selectDePagamento()!, { target: { value: "cash" } });
    fireEvent.click(await botaoFechar(/receber R\$\s*30,00/));
    await waitFor(() => expect(mocks.fechar).toHaveBeenCalled());
    expect(mocks.fechar.mock.calls[0]).toEqual([
      "dz23_close_comanda",
      expect.objectContaining({ _payment_method: "cash", _pago_online_esperado: 2000 }),
    ]);
  });

  it("pago todo online: não pede a forma de pagamento", async () => {
    mocks.online = pago(5000);
    abrir();
    expect(await conta()).toContain("Falta receberR$ 0,00");
    expect(selectDePagamento()).toBeUndefined();
    fireEvent.click(await botaoFechar(/receber R\$\s*0,00/));
    await waitFor(() =>
      expect(mocks.fechar).toHaveBeenCalledWith(
        "dz23_close_comanda",
        expect.objectContaining({ _payment_method: null, _pago_online_esperado: 5000 }),
      ),
    );
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("pago a mais: diz a sobra antes e depois de fechar", async () => {
    mocks.online = pago(6000);
    mocks.fechar.mockReturnValue(fechou({ pago_online_cents: 5000, sobra_online_cents: 1000 }));
    abrir();
    expect(
      await screen.findByText(
        /R\$\s*10,00 online a mais do que o total\. A devolução é feita pela Agenda/,
      ),
    ).toBeTruthy();
    fireEvent.click(await botaoFechar(/receber/));
    await waitFor(() =>
      expect(mocks.aviso).toHaveBeenCalledWith(expect.stringMatching(/R\$\s*10,00 online a mais/)),
    );
  });

  it("com cupom não inventa o que falta: diz que desconta ao fechar", async () => {
    abrir();
    await conta();
    fireEvent.change(screen.getByLabelText("Cupom"), { target: { value: "VOLTA10" } });
    expect(await screen.findByText(/R\$\s*20,00 já pagos online serão descontados/)).toBeTruthy();
    expect(screen.queryByText("Falta receber")).toBeNull();
  });

  it("comanda só com produto: o sinal é do serviço e não desconta", async () => {
    mocks.itens = [{ kind: "product", total: 3000 }];
    abrir();
    fireEvent.click(await botaoFechar(/^Fechar comanda \(R\$\s*30,00\)$/));
    expect(screen.queryByText("Falta receber")).toBeNull();
    expect(mocks.erro).toHaveBeenCalledWith("Selecione a forma de pagamento");
    fireEvent.change(selectDePagamento()!, { target: { value: "pix" } });
    fireEvent.click(await botaoFechar(/^Fechar comanda/));
    await waitFor(() =>
      expect(mocks.fechar).toHaveBeenCalledWith(
        "dz23_close_comanda",
        expect.objectContaining({ _pago_online_esperado: 0 }),
      ),
    );
  });

  it("não conseguiu conferir: avisa, não deixa fechar, e tentar de novo resolve", async () => {
    mocks.online = { data: null, error: { message: "caiu" } };
    abrir();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toMatch(/não foi possível conferir se já há pagamento online/i);
    expect((await botaoFechar(/fechar comanda/i)).disabled).toBe(true);
    mocks.online = pago(2000);
    fireEvent.click(within(aviso).getByRole("button", { name: "Tentar de novo" }));
    await conta();
    expect((await botaoFechar(/fechar comanda/i)).disabled).toBe(false);
  });

  it("o valor mudou no meio: não fecha, avisa e relê", async () => {
    mocks.fechar.mockReturnValue({
      data: [{ ok: false, reason: "pago_online_mudou" }],
      error: null,
    });
    abrir();
    await conta();
    fireEvent.change(selectDePagamento()!, { target: { value: "cash" } });
    mocks.online = pago(0);
    fireEvent.click(await botaoFechar(/receber/));
    await waitFor(() =>
      expect(mocks.erro).toHaveBeenCalledWith(expect.stringMatching(/pagamento online.*mudou/i)),
    );
    await botaoFechar(/^Fechar comanda \(R\$\s*50,00\)$/);
    expect(mocks.leituras).toBe(2);
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("contestação perdida: não diz que o banco ainda analisa nem que tudo segue descontado", async () => {
    mocks.online = pago(0, true, true);
    abrir();
    expect(await screen.findByText(/O banco devolveu ao cliente um pagamento online/)).toBeTruthy();
    expect(screen.queryByText(/durante a análise do banco/)).toBeNull();
  });

  it("pagamento contestado: avisa que não desconta", async () => {
    mocks.online = pago(0, true);
    abrir();
    expect(await screen.findByText(/contestado neste atendimento/)).toBeTruthy();
  });

  it("comanda avulsa: nem pergunta pelo pagamento online", async () => {
    mocks.comanda.appointment_id = null;
    abrir();
    expect((await botaoFechar(/^Fechar comanda \(/)).disabled).toBe(false);
    expect(mocks.leituras).toBe(0);
  });

  it("fechada: mostra as duas partes", async () => {
    mocks.comanda = {
      ...mocks.comanda,
      status: "closed",
      payment_method: "cash",
      pago_online_cents: 2000,
    };
    abrir();
    expect(await screen.findByText(/Pago online R\$\s*20,00, no local R\$\s*30,00/)).toBeTruthy();
  });

  it.each([
    [() => pago(2000, true), /em contestação no cartão.*sai duas vezes/],
    [
      () => ({ data: null, error: { message: "caiu" } }),
      /Não conseguimos conferir se há contestação no cartão/,
    ],
  ])("fechada, caso %#: a janela de devolver avisa da contestação", async (lido, texto) => {
    mocks.comanda = {
      ...mocks.comanda,
      status: "closed",
      payment_method: "cash",
      pago_online_cents: 2000,
    };
    mocks.online = lido() as typeof mocks.online;
    mocks.fechar.mockReturnValue({
      data: { devolucoes: [], saldo_cents: 3000, pode_devolver: true, formas: [] },
      error: null,
    });
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Devolver ao cliente" }));
    const janela = await screen.findByRole("dialog");
    await waitFor(() => expect(within(janela).getByRole("note").textContent).toMatch(texto));
  });

  it("fechada, sem conseguir conferir: pede nova tentativa, e só libera se ela também falhar", async () => {
    mocks.comanda = {
      ...mocks.comanda,
      status: "closed",
      payment_method: "cash",
      pago_online_cents: 2000,
    };
    mocks.online = { data: null, error: { message: "caiu" } } as typeof mocks.online;
    mocks.fechar.mockReturnValue({
      data: { devolucoes: [], saldo_cents: 3000, pode_devolver: true, formas: [] },
      error: null,
    });
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Devolver ao cliente" }));
    const janela = await screen.findByRole("dialog");
    const confirmar = () =>
      within(janela).getByRole<HTMLButtonElement>("button", { name: /^Devolver/ });
    const tentar = () => within(janela).findByRole("button", { name: "Tentar de novo" });
    await tentar();
    // a da tela e a da janela; nenhuma repetição sozinha: quem está com o cliente na frente não espera duas vezes
    expect(mocks.leituras).toBe(2);
    expect(confirmar().disabled).toBe(true);
    // a internet volta e a tela relê sozinha: não vale como a nova tentativa da pessoa
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(mocks.leituras).toBe(3));
    await act(async () => {});
    expect(confirmar().disabled).toBe(true);
    fireEvent.click(await tentar());
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    expect(mocks.leituras).toBe(4);
    expect(within(janela).getByRole("note").textContent).toMatch(/Não conseguimos conferir/);
    // e a que dá certo tira o aviso
    mocks.online = pago(2000);
    fireEvent.click(await tentar());
    await waitFor(() => expect(within(janela).queryByRole("note")).toBeNull());
    expect(confirmar().disabled).toBe(false);
  });

  it.each([
    ["surgiu uma contestação", () => pago(2000, true), /sai duas vezes/, false],
    [
      "a leitura caiu",
      () => ({ data: null, error: { message: "caiu" } }),
      /Não conseguimos conferir/,
      true,
    ],
  ])(
    "fechada: a tela leu sem contestação e depois %s; a janela lê de novo",
    async (_caso, depois, texto, trava) => {
      mocks.comanda = {
        ...mocks.comanda,
        status: "closed",
        payment_method: "cash",
        pago_online_cents: 2000,
      };
      mocks.fechar.mockReturnValue({
        data: { devolucoes: [], saldo_cents: 3000, pode_devolver: true, formas: [] },
        error: null,
      });
      abrir();
      const devolver = await screen.findByRole("button", { name: "Devolver ao cliente" });
      await waitFor(() => expect(mocks.leituras).toBe(1));
      await act(async () => {});
      mocks.online = depois();
      fireEvent.click(devolver);
      const janela = await screen.findByRole("dialog");
      await waitFor(() => expect(within(janela).getByRole("note").textContent).toMatch(texto));
      expect(
        within(janela).getByRole<HTMLButtonElement>("button", { name: /^Devolver/ }).disabled,
      ).toBe(trava);
    },
  );

  it("fechada: confirmar a devolução espera a leitura da contestação voltar", async () => {
    let soltar = () => {};
    mocks.segurar = new Promise((r) => (soltar = r));
    mocks.comanda = {
      ...mocks.comanda,
      status: "closed",
      payment_method: "cash",
      pago_online_cents: 2000,
    };
    mocks.online = pago(2000, true);
    mocks.fechar.mockReturnValue({
      data: { devolucoes: [], saldo_cents: 3000, pode_devolver: true, formas: [] },
      error: null,
    });
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Devolver ao cliente" }));
    const janela = await screen.findByRole("dialog");
    const confirmar = () =>
      within(janela).getByRole<HTMLButtonElement>("button", { name: /^Devolver/ });
    expect(confirmar().disabled).toBe(true);
    expect(within(janela).getByText("Conferindo se há contestação no cartão...")).toBeTruthy();
    soltar();
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    expect(within(janela).getByRole("note").textContent).toMatch(/sai duas vezes/);
  });
});

describe("Comanda de estabelecimento suspenso (20261124003458)", () => {
  const MOTIVO = /estabelecimento está suspenso, e a comanda não pode ser fechada agora/;

  it("diz o motivo junto do botão de fechar, que continua lá", async () => {
    mocks.podeEncerrar = { data: false, error: null };
    abrir();
    const motivo = await screen.findByText(MOTIVO);
    // o aviso inteiro já está no topo do painel: aqui, só o motivo
    expect(motivo.textContent).not.toContain("Fale com o Brizu");
    const botao = await botaoFechar(/^Fechar comanda/);
    expect(botao.getAttribute("aria-describedby")).toBe(motivo.id);
  });

  it.each([
    ["em dia", { data: true, error: null }],
    ["resposta nula", { data: null, error: null }],
    ["leitura que falhou", { data: null, error: { message: "caiu" } }],
  ])("%s: não diz que está suspenso", async (_, resposta) => {
    mocks.podeEncerrar = resposta;
    abrir();
    await conta();
    const botao = await botaoFechar(/^Fechar comanda/);
    expect(screen.queryByText(MOTIVO)).toBeNull();
    expect(botao.getAttribute("aria-describedby")).toBeNull();
  });

  it("suspenso com a tela já aberta: a recusa do banco vira o mesmo motivo", async () => {
    mocks.fechar.mockReturnValue({
      data: null,
      error: { code: "42501", message: "shop_is_read_only" },
    });
    abrir();
    await conta();
    fireEvent.change(selectDePagamento()!, { target: { value: "cash" } });
    fireEvent.click(await botaoFechar(/^Fechar comanda/));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalledWith(expect.stringMatching(MOTIVO)));
  });
});
