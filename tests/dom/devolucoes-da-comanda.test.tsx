import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// "Devolver ao cliente" na comanda fechada (migração 20261124003161): quem pode, quanto e até quando vem do banco.

type Resposta = { data: unknown; error: null | { code?: string; message: string } };
const mocks = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  respostas: {} as Record<string, unknown>,
  sucesso: vi.fn(),
  falha: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.falha } }));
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
      <select
        id="devolucao-forma"
        value={p.value}
        onChange={(e) => p.onValueChange(e.target.value)}
      >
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

// o Checkbox do Radix mede o próprio tamanho, e o jsdom não tem ResizeObserver
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const { DevolucoesDaComanda } = await import("@/components/comandas/devolucoes-da-comanda");

const DEVOLUCAO = {
  id: "d1",
  valor_cents: 3000,
  forma: "cash",
  motivo: "não gostou do corte",
  feita_em: "2026-12-25T17:30:00Z",
  feita_por: "Dora Prova",
  desfeita_em: null,
  desfeita_por: null,
  nao_desfaz: null,
};
const le = (r: {
  pode?: boolean;
  saldo?: number | null;
  devolucoes?: unknown[];
  formas?: unknown[];
  gorjetas?: unknown[];
}): Resposta => ({
  data: {
    pode_devolver: r.pode ?? true,
    saldo_cents: r.saldo === undefined ? 5000 : r.saldo,
    devolucoes: r.devolucoes ?? [],
    formas: r.formas ?? [],
    gorjetas: r.gorjetas ?? [],
  },
  error: null,
});
const chamadas = (nome: string) => mocks.rpcs.filter((r) => r.nome === nome).map((r) => r.args);

function renderizar(
  props: { online?: number; contestado?: boolean; perdida?: boolean; forma?: string | null } = {},
  Componente = DevolucoesDaComanda,
) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Componente
        shopId="loja"
        comandaId="c1"
        formaDaVenda={props.forma === undefined ? "cash" : props.forma}
        pagoOnline={props.online ?? 0}
        contestado={props.contestado ?? false}
        perdida={props.perdida ?? false}
        conferirContestacao={() =>
          Promise.resolve({
            contestado: props.contestado ?? false,
            perdida: props.perdida ?? false,
          })
        }
        fuso="America/Sao_Paulo"
        acesso="eu:owner"
      />
    </QueryClientProvider>,
  );
}
async function abrir() {
  fireEvent.click(await screen.findByRole("button", { name: "Devolver ao cliente" }));
  return screen.findByRole("dialog");
}
const escrever = (rotulo: string, value: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value } });

beforeEach(() => {
  mocks.rpcs = [];
  mocks.sucesso.mockReset();
  mocks.falha.mockReset();
  mocks.respostas = { brizu_devolucoes_da_comanda: le({}) };
});

describe("devolver", () => {
  it("começa com o que resta e a forma da venda, e manda o pedido uma vez só", async () => {
    mocks.respostas.brizu_devolver_no_balcao = { data: { ok: true }, error: null };
    renderizar();
    const janela = await abrir();
    expect(janela).toHaveTextContent(/até R\$\s50,00/);
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("50,00");
    expect(screen.getByLabelText("Como o dinheiro volta")).toHaveValue("cash");
    expect(janela).toHaveTextContent("o caixa precisa estar aberto");
    escrever("Como o dinheiro volta", "pix");
    expect(janela).toHaveTextContent("Não mexe na gaveta");
    escrever("Valor (R$)", "30,00");
    escrever("Motivo", "  não gostou  ");
    const botao = screen.getByRole("button", { name: /^Devolver R\$\s30,00$/ });
    fireEvent.click(botao);
    fireEvent.click(botao);
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledTimes(1));
    expect(chamadas("brizu_devolver_no_balcao")).toEqual([
      {
        _comanda_id: "c1",
        _valor_cents: 3000,
        _forma: "pix",
        _motivo: "não gostou",
        _chave: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // relê do banco: o saldo e a lista mudaram
    await waitFor(() => expect(chamadas("brizu_devolucoes_da_comanda")).toHaveLength(2));
  });

  it("por uma forma em que não entrou tanto: avisa, e só segue com a confirmação daquele pedido", async () => {
    mocks.respostas.brizu_devolver_no_balcao = {
      data: { ok: false, code: "FORMA_DIFERENTE", resta_cents: 2000 },
      error: null,
    };
    renderizar({ forma: "varias" });
    const janela = await abrir();
    expect(screen.getByLabelText("Como o dinheiro volta")).toHaveValue("");
    escrever("Como o dinheiro volta", "cash");
    escrever("Valor (R$)", "30,00");
    escrever("Motivo", "não gostou");
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$\s30,00$/ }));
    await waitFor(() =>
      expect(janela).toHaveTextContent(/Em dinheiro, só restam R\$\s20,00 desta comanda/),
    );
    expect(chamadas("brizu_devolver_no_balcao")[0]).not.toHaveProperty("_ciente");
    // mudou o pedido: a confirmação de antes não vale para ele
    escrever("Valor (R$)", "31,00");
    expect(screen.queryByRole("button", { name: /mesmo assim/ })).toBeNull();
    escrever("Valor (R$)", "30,00");
    mocks.respostas.brizu_devolver_no_balcao = { data: { ok: true }, error: null };
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$\s30,00 mesmo assim$/ }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledTimes(1));
    expect(chamadas("brizu_devolver_no_balcao")[1]).toMatchObject({
      _valor_cents: 3000,
      _forma: "cash",
      _ciente: true,
    });
  });

  it("valor, forma ou motivo que não servem nem saem da tela", async () => {
    renderizar({ forma: "online" });
    await abrir();
    const enviar = () => fireEvent.submit(screen.getByLabelText("Motivo").closest("form")!);
    for (const ruim of ["", "0", "50,01", "1,234"]) {
      escrever("Valor (R$)", ruim);
      enviar();
      expect(screen.getByRole("alert")).toHaveTextContent(/Informe um valor de até R\$\s50,00/);
    }
    escrever("Valor (R$)", "50");
    enviar();
    expect(screen.getByRole("alert")).toHaveTextContent("Escolha como o dinheiro volta.");
    escrever("Como o dinheiro volta", "pix");
    escrever("Motivo", " a ");
    enviar();
    expect(screen.getByRole("alert")).toHaveTextContent("Escreva o motivo");
    expect(chamadas("brizu_devolver_no_balcao")).toEqual([]);
  });

  it("sem resposta, tentar de novo repete a mesma chave, mesmo fechando a janela", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.respostas.brizu_devolver_no_balcao = {
      data: null,
      error: { message: "TypeError: Failed to fetch" },
    };
    renderizar();
    await abrir();
    escrever("Valor (R$)", "20");
    escrever("Motivo", "engano");
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("a devolução não sai duas vezes");
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    await abrir();
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("20");
    mocks.respostas.brizu_devolver_no_balcao = { data: { ok: true, repetida: true }, error: null };
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    const [a, b] = chamadas("brizu_devolver_no_balcao");
    expect(b).toEqual(a);
  });

  it.each([
    ["saindo da tela e voltando", async () => {}],
    // recarregar a página perde a memória do módulo: sobra o sessionStorage
    ["recarregando a página", async () => void vi.resetModules()],
  ])("sem resposta, %s: o pedido seguinte leva a mesma chave", async (_nome, sair) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.respostas.brizu_devolver_no_balcao = {
      data: null,
      error: { message: "TypeError: Failed to fetch" },
    };
    const { unmount } = renderizar();
    await abrir();
    escrever("Valor (R$)", "20");
    escrever("Motivo", "engano da Ana");
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    await screen.findByRole("alert");
    // o motivo é texto livre e pode citar o cliente: não fica no navegador
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("Ana");
    unmount();
    await sair();
    mocks.respostas.brizu_devolver_no_balcao = {
      data: { ok: false, code: "CHAVE_DE_OUTRO_PEDIDO" },
      error: null,
    };
    const depois = await import("@/components/comandas/devolucoes-da-comanda");
    renderizar({}, depois.DevolucoesDaComanda);
    await abrir();
    escrever("Motivo", "outro motivo");
    fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("já tinha sido registrado");
    const [a, b] = chamadas("brizu_devolver_no_balcao");
    expect(b!._chave).toBe(a!._chave);
  });

  it.each([
    [{ code: "CAIXA_FECHADO" }, /O caixa está fechado\. Abra o caixa/],
    [{ code: "ACIMA_DO_SALDO", saldo_cents: 1000 }, /agora é possível devolver até R\$\s10,00/],
    [{ code: "ACIMA_DO_SALDO", saldo_cents: 0 }, /já foi devolvido/],
    [{ code: "CHAVE_DE_OUTRO_PEDIDO" }, /já tinha sido registrado/],
  ])("recusa %o: explica, e o próximo pedido tem outra chave", async (recusa, texto) => {
    mocks.respostas.brizu_devolver_no_balcao = { data: { ok: false, ...recusa }, error: null };
    renderizar();
    await abrir();
    escrever("Motivo", "engano");
    const enviar = () => fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
    enviar();
    expect(await screen.findByRole("alert")).toHaveTextContent(texto);
    expect(mocks.sucesso).not.toHaveBeenCalled();
    enviar();
    await waitFor(() => expect(chamadas("brizu_devolver_no_balcao")).toHaveLength(2));
    const [a, b] = chamadas("brizu_devolver_no_balcao");
    expect(b!._chave).not.toBe(a!._chave);
  });

  it("sem permissão e plano só leitura não viram erro técnico", async () => {
    renderizar();
    await abrir();
    escrever("Motivo", "engano");
    for (const [message, texto] of [
      ["forbidden", "Peça a quem é responsável."],
      ["shop_is_read_only", "O plano precisa ser regularizado"],
    ]) {
      mocks.respostas.brizu_devolver_no_balcao = { data: null, error: { code: "42501", message } };
      fireEvent.click(screen.getByRole("button", { name: /^Devolver R\$/ }));
      await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(texto!));
    }
  });
});

describe("a gorjeta ao devolver o serviço (20261124003483)", () => {
  const G = {
    id: "g1",
    nome: "Ana Prova",
    valor_cents: 1000,
    forma: "pix",
    devolvida_em: null,
    entregue: true,
  };
  async function devolverServico(marcar: boolean) {
    mocks.respostas.brizu_devolucoes_da_comanda = le({
      gorjetas: [G, { ...G, id: "g2", devolvida_em: "2026-12-25T17:30:00Z" }],
    });
    mocks.respostas.brizu_devolver_no_balcao = { data: { ok: true }, error: null };
    renderizar();
    await abrir();
    const caixa = screen.getByRole("checkbox", {
      name: /Devolver também a gorjeta de R\$\s10,00\?/,
    });
    expect(caixa).not.toBeChecked();
    if (marcar) {
      fireEvent.click(caixa);
      expect(screen.getByText(/sai do estabelecimento/)).toBeInTheDocument();
    }
    escrever("Motivo", "não gostou");
    const enviar = screen.getByRole("button", { name: /^Devolver R\$/ });
    await waitFor(() => expect(enviar).toBeEnabled());
    fireEvent.click(enviar);
    await waitFor(() => expect(chamadas("brizu_devolver_no_balcao")).toHaveLength(1));
  }

  it("não volta sozinha", async () => {
    await devolverServico(false);
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalled());
    expect(chamadas("brizu_devolver_gorjeta")).toEqual([]);
  });

  it("marcada, volta pela mesma forma, só a que ainda não voltou", async () => {
    mocks.respostas.brizu_devolver_gorjeta = { data: { ok: true }, error: null };
    await devolverServico(true);
    await waitFor(() =>
      expect(chamadas("brizu_devolver_gorjeta")).toEqual([{ _gorjeta_id: "g1", _forma: "cash" }]),
    );
  });

  it("o serviço voltou e a gorjeta não: a tela diz os dois", async () => {
    mocks.respostas.brizu_devolver_gorjeta = {
      data: { ok: false, code: "CAIXA_FECHADO" },
      error: null,
    };
    await devolverServico(true);
    await waitFor(() =>
      expect(mocks.falha).toHaveBeenCalledWith(
        expect.stringMatching(/devolução do serviço foi registrada, mas a da gorjeta não/),
        { description: expect.stringMatching(/caixa/i) },
      ),
    );
  });
});

describe("a lista e o desfazer", () => {
  it("mostra valor, forma, motivo, quem e quando no relógio do estabelecimento", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({
      devolucoes: [
        DEVOLUCAO,
        {
          ...DEVOLUCAO,
          id: "d2",
          forma: "other",
          motivo: null,
          desfeita_em: "2026-12-25T18:00:00Z",
          desfeita_por: "Sara Prova",
          nao_desfaz: "JA_DESFEITA",
        },
      ],
    });
    renderizar();
    const [a, b] = await screen.findAllByRole("listitem");
    expect(a).toHaveTextContent("não gostou do corte");
    expect(a).toHaveTextContent("Dora Prova, 25/12/2026 às 14:30");
    expect(a).toHaveTextContent(/R\$\s30,00Dinheiro/);
    expect(b).toHaveTextContent("Motivo removido a pedido do cliente");
    expect(b).toHaveTextContent("Desfeita por Sara Prova, 25/12/2026 às 15:00");
    expect(b).toHaveTextContent("Outro");
    expect(within(b!).queryByRole("button")).toBeNull();
  });

  it("desfaz depois de confirmar, e relê", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ devolucoes: [DEVOLUCAO] });
    mocks.respostas.brizu_desfazer_devolucao = { data: { ok: true }, error: null };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /^Desfazer a devolução de R\$/ }));
    const janela = await screen.findByRole("alertdialog");
    expect(janela).toHaveTextContent("volta a contar na gaveta");
    expect(chamadas("brizu_desfazer_devolucao")).toEqual([]);
    fireEvent.click(within(janela).getByRole("button", { name: "Desfazer devolução" }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Devolução desfeita."));
    expect(chamadas("brizu_desfazer_devolucao")).toEqual([{ _devolucao_id: "d1" }]);
    expect(chamadas("brizu_devolucoes_da_comanda")).toHaveLength(2);
  });

  it("o caixa fechou nesse meio-tempo: a janela diz por que não desfez", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ devolucoes: [DEVOLUCAO] });
    mocks.respostas.brizu_desfazer_devolucao = {
      data: { ok: false, code: "CAIXA_FECHADO" },
      error: null,
    };
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: /^Desfazer a devolução/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer devolução" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("não é mais possível desfazer");
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it.each([
    ["CAIXA_FECHADO", "O caixa desta devolução já fechou"],
    ["OUTRO_DIA", "no mesmo dia da devolução"],
  ])("fora do prazo (%s): sem botão, com a explicação", async (nao_desfaz, texto) => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({
      devolucoes: [{ ...DEVOLUCAO, nao_desfaz }],
    });
    renderizar();
    expect(await screen.findByText(new RegExp(texto))).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Desfazer/ })).toBeNull();
  });
});

describe("quem vê o quê", () => {
  it("quem só lê vê a lista, sem devolver, sem desfazer e sem o prazo", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({
      pode: false,
      saldo: null,
      devolucoes: [DEVOLUCAO, { ...DEVOLUCAO, id: "d2", nao_desfaz: "OUTRO_DIA" }],
    });
    renderizar({ online: 2000 });
    expect(await screen.findAllByText("não gostou do corte")).toHaveLength(2);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/no mesmo dia|pagos online/)).toBeNull();
  });

  it("quem só lê e não tem o que ver não vê nada", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ pode: false, saldo: null });
    const { container } = renderizar({ online: 2000 });
    await waitFor(() => expect(mocks.rpcs).toHaveLength(1));
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });

  it("online contestado: não manda estornar, e avisa para não devolver em dinheiro", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ saldo: 3000 });
    renderizar({ online: 2000, contestado: true });
    expect(
      await screen.findByText(/contestou este pagamento.*Não devolva essa parte/),
    ).toBeTruthy();
    expect(screen.queryByText(/Estornar/)).toBeNull();
    // a parte paga no balcão continua podendo voltar
    expect(screen.getByRole("button", { name: /Devolver ao cliente/ })).toBeTruthy();
  });

  it("contestação perdida: o banco já devolveu, e a tela não diz que ele vai decidir", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ saldo: 3000 });
    renderizar({ online: 2000, contestado: true, perdida: true });
    expect(
      await screen.findByText(/o banco já devolveu o valor a ele.*Não devolva essa parte de novo/),
    ).toBeTruthy();
    expect(screen.queryByText(/vai decidir/)).toBeNull();
  });

  it.each([
    [{ contestado: true }, /em contestação no cartão.*o valor sai duas vezes/],
    [{ contestado: true, perdida: true }, /o banco já devolveu o valor a ele/],
  ])("janela de confirmar com contestação %o: avisa antes, e não bloqueia", async (caso, texto) => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ saldo: 3000 });
    renderizar({ online: 2000, ...caso });
    const janela = await abrir();
    expect(within(janela).getByRole("note").textContent).toMatch(texto);
    expect(
      within(janela).getByRole<HTMLButtonElement>("button", { name: /^Devolver/ }).disabled,
    ).toBe(false);
  });

  it("janela de confirmar sem contestação: nenhum aviso", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ saldo: 3000 });
    renderizar({ online: 2000 });
    expect(within(await abrir()).queryByRole("note")).toBeNull();
  });

  it("tudo online: sem botão, e a tela diz por onde volta", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = le({ saldo: 0 });
    renderizar({ online: 5000 });
    expect(await screen.findByText(/R\$\s50,00 foram pagos online.*Agenda/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Devolver ao cliente" })).toBeNull();
  });

  it("leitura que falha oferece tentar de novo", async () => {
    mocks.respostas.brizu_devolucoes_da_comanda = { data: null, error: { message: "falhou" } };
    renderizar();
    const tentar = await screen.findByRole("button", { name: "Tentar de novo" });
    mocks.respostas.brizu_devolucoes_da_comanda = le({});
    fireEvent.click(tentar);
    expect(await screen.findByRole("button", { name: "Devolver ao cliente" })).toBeTruthy();
  });
});
