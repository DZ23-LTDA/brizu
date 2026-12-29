import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  respostas: {} as Record<string, unknown>,
  rpcs: [] as { nome: string; args: Record<string, unknown> }[],
  sucesso: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.rpcs.push({ nome, args });
      return Promise.resolve(mocks.respostas[nome] ?? { data: null, error: null });
    },
  },
}));
// o Select do Radix não abre no jsdom
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    children: React.ReactNode;
  }) => (
    <select aria-label="Profissional" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const { AdiantamentosDaEquipe } =
  await import("@/components/adiantamentos/adiantamentos-da-equipe");
const { MeusAdiantamentos } = await import("@/components/adiantamentos/meus-adiantamentos");
const { AdiantamentosNoCaixa } = await import("@/components/adiantamentos/adiantamentos-no-caixa");
const { PagarComAdiantamento } = await import("@/components/adiantamentos/pagar-com-adiantamento");

const adiantamento = (id: string, muda: object = {}) => ({
  id,
  valor_cents: 10000,
  forma: "cash" as const,
  dado_em: "2026-12-28T15:00:00Z",
  dado_por: "Dona",
  baixado_cents: 0,
  cancelado_em: null,
  cancelado_motivo: null,
  ...muda,
});
const EQUIPE = [
  {
    profissional_id: "ana",
    nome: "Ana",
    na_equipe: true,
    saldo_cents: 14000,
    pendente_cents: 6000,
    nao_cobrado_cents: 3000,
    adiantamentos: [
      adiantamento("aberto"),
      adiantamento("parte", { forma: "pix", baixado_cents: 6000 }),
      adiantamento("cancelado", {
        cancelado_em: "2026-12-28T16:00:00Z",
        cancelado_motivo: "Valor errado",
      }),
    ],
    baixas: [
      {
        id: "d1",
        tipo: "comissao" as const,
        valor_cents: 6000,
        motivo: null,
        em: "2026-12-28T17:00:00Z",
      },
    ],
  },
  {
    profissional_id: "bia",
    nome: "Bia",
    na_equipe: false,
    saldo_cents: 3000,
    pendente_cents: 0,
    nao_cobrado_cents: 1500,
    adiantamentos: [adiantamento("da-bia", { valor_cents: 3000 })],
    baixas: [],
  },
  {
    profissional_id: "caio",
    nome: "Caio",
    na_equipe: true,
    saldo_cents: 0,
    pendente_cents: 50000,
    nao_cobrado_cents: 0,
    adiantamentos: [],
    baixas: [],
  },
];
const mudou = vi.fn();
const abrirEquipe = () =>
  render(
    <AdiantamentosDaEquipe loja="loja" fuso="America/Sao_Paulo" equipe={EQUIPE} onMudou={mudou} />,
  );
const pedidos = (nome: string) => mocks.rpcs.filter((r) => r.nome === nome);
const ok = (data: unknown) => ({ data, error: null });

beforeEach(() => {
  mocks.respostas = {};
  mocks.rpcs = [];
  mocks.sucesso.mockReset();
  mudou.mockReset();
});
afterEach(cleanup);

function preencher(profissional: string, valor: string, forma: RegExp) {
  fireEvent.click(screen.getByRole("button", { name: "Dar adiantamento" }));
  fireEvent.change(screen.getByLabelText("Profissional"), { target: { value: profissional } });
  fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: valor } });
  fireEvent.click(screen.getByLabelText(forma));
}

describe("adiantamentos da equipe", () => {
  it("mostra quem tem adiantamento, também quem saiu, e só deixa cancelar o que não teve desconto", () => {
    abrirEquipe();
    expect(screen.getByText(/Falta descontar.*140,00/)).toBeInTheDocument();
    expect(screen.getByText("Fora da equipe")).toBeInTheDocument();
    // soma a equipe inteira, também quem saiu
    expect(screen.getByText(/Adiantamentos não cobrados/)).toHaveTextContent(
      /45,00\. Não estão nas despesas/,
    );
    expect(screen.queryByText("Caio")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: /^Cancelar o adiantamento/, hidden: true }),
    ).toHaveLength(2);
    expect(screen.getByText(/Valor errado/)).toBeInTheDocument();
  });

  it("sem nada perdoado, o total não aparece", () => {
    render(
      <AdiantamentosDaEquipe loja="loja" fuso="UTC" equipe={EQUIPE.slice(2)} onMudou={mudou} />,
    );
    expect(screen.queryByText(/Adiantamentos não cobrados/)).toBeNull();
  });

  it("dá o adiantamento; quem saiu não aparece para escolher; repetir a mesma janela usa a mesma chave", async () => {
    mocks.respostas.brizu_dar_adiantamento = { data: null, error: { message: "sem rede" } };
    abrirEquipe();
    preencher("ana", "100,00", /Dinheiro/);
    expect(screen.queryByRole("option", { name: "Bia" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Registrar adiantamento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("não é registrado duas vezes");
    mocks.respostas.brizu_dar_adiantamento = ok({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "Registrar adiantamento" }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Adiantamento registrado."));
    const [a, b] = pedidos("brizu_dar_adiantamento").map((p) => p.args);
    expect(a).toMatchObject({ _profissional_id: "ana", _valor_cents: 10000, _forma: "cash" });
    expect(b).toEqual(a);
    expect(mudou).toHaveBeenCalledTimes(2);
    // outra abertura é outro adiantamento
    preencher("ana", "100,00", /Dinheiro/);
    fireEvent.click(screen.getByRole("button", { name: "Registrar adiantamento" }));
    await waitFor(() => expect(pedidos("brizu_dar_adiantamento")).toHaveLength(3));
    expect(pedidos("brizu_dar_adiantamento")[2].args._chave).not.toBe(a._chave);
  });

  it("em dinheiro, o lembrete é sempre o mesmo, qualquer que seja o valor", () => {
    abrirEquipe();
    preencher("caio", "1,00", /Dinheiro/);
    const lembrete = "Confira se há esse dinheiro no caixa.";
    expect(screen.getByText(lembrete)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Valor (R$)"), { target: { value: "99.000,00" } });
    expect(screen.getByText(lembrete)).toBeInTheDocument();
    // passa da comissão pendente: avisa, sem travar
    expect(screen.getByRole("status")).toHaveTextContent("passa da comissão pendente");
    expect(screen.getByRole("button", { name: "Registrar adiantamento" })).toBeEnabled();
  });

  it("caixa fechado: diz o que fazer e não registra", async () => {
    mocks.respostas.brizu_dar_adiantamento = ok({ ok: false, code: "CAIXA_FECHADO" });
    abrirEquipe();
    preencher("ana", "10", /Dinheiro/);
    fireEvent.click(screen.getByRole("button", { name: "Registrar adiantamento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("O caixa está fechado");
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("cancelar exige motivo e diz para onde o dinheiro volta", async () => {
    mocks.respostas.brizu_cancelar_adiantamento = ok({ ok: true });
    abrirEquipe();
    fireEvent.click(
      screen.getAllByRole("button", {
        name: /^Cancelar o adiantamento .* de Ana/,
        hidden: true,
      })[0],
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("volta para o caixa aberto");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar adiantamento" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Escreva o motivo.");
    expect(pedidos("brizu_cancelar_adiantamento")).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: " Errei o valor " } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar adiantamento" }));
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Adiantamento cancelado."));
    expect(pedidos("brizu_cancelar_adiantamento")[0].args).toEqual({
      _adiantamento_id: "aberto",
      _motivo: "Errei o valor",
    });
  });
});

describe("encerrar o que falta", () => {
  const abrir = (nome: string) => {
    abrirEquipe();
    fireEvent.click(
      screen.getByRole("button", {
        name: `Encerrar o que falta do adiantamento de ${nome}`,
        hidden: true,
      }),
    );
  };
  const registrar = () => fireEvent.click(screen.getByRole("button", { name: "Registrar" }));

  it("quem saiu devolve em dinheiro uma parte: diz que entra no caixa e manda o saldo visto", async () => {
    mocks.respostas.brizu_encerrar_adiantamento = ok({ ok: true });
    abrir("Bia");
    registrar();
    expect(screen.getByRole("alert")).toHaveTextContent("Escolha o que aconteceu.");
    fireEvent.click(screen.getByLabelText("Devolveu em dinheiro"));
    expect(screen.getByRole("dialog")).toHaveTextContent("entra no caixa aberto");
    const valor = screen.getByLabelText(/Valor devolvido/);
    expect(valor).toHaveValue("30,00");
    fireEvent.change(valor, { target: { value: "30,01" } });
    registrar();
    expect(screen.getByRole("alert")).toHaveTextContent(/até.*30,00/);
    fireEvent.change(valor, { target: { value: "12" } });
    registrar();
    expect(screen.getByRole("alert")).toHaveTextContent("Escreva o motivo.");
    expect(pedidos("brizu_encerrar_adiantamento")).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: " Acerto final " } });
    registrar();
    await waitFor(() => expect(mocks.sucesso).toHaveBeenCalledWith("Devolução registrada."));
    expect(pedidos("brizu_encerrar_adiantamento")[0].args).toEqual({
      _shop_id: "loja",
      _profissional_id: "bia",
      _tipo: "devolvido",
      _forma: "cash",
      _valor_cents: 1200,
      _saldo_cents: 3000,
      _motivo: "Acerto final",
    });
  });

  it("sem receber é o saldo inteiro, sem campo de valor nem forma; saldo mudado avisa", async () => {
    mocks.respostas.brizu_encerrar_adiantamento = ok({ ok: false, code: "SALDO_MUDOU" });
    abrir("Bia");
    fireEvent.click(screen.getByLabelText("Não vou cobrar"));
    expect(
      screen.getByText(/Este valor não entra como despesa\. Fale com seu contador\./),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/Valor devolvido/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: "Combinado" } });
    registrar();
    expect(await screen.findByRole("alert")).toHaveTextContent("mudou e nada foi registrado");
    expect(pedidos("brizu_encerrar_adiantamento")[0].args).toEqual({
      _shop_id: "loja",
      _profissional_id: "bia",
      _tipo: "sem_receber",
      _valor_cents: 3000,
      _saldo_cents: 3000,
      _motivo: "Combinado",
    });
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });
});

describe("pagar com adiantamento", () => {
  const pagamento = {
    profissional: "ana",
    nome: "Ana",
    quantidade: 3,
    total: 30000,
    saldo: 10000,
    ate: "agora",
  };
  it("propõe o adiantamento inteiro; a dona diminui, nunca passa, e vazio é sem desconto", async () => {
    const pagar = vi.fn().mockResolvedValue(undefined);
    render(<PagarComAdiantamento pagamento={pagamento} onFechar={vi.fn()} onPagar={pagar} />);
    const campo = screen.getByLabelText(/Descontar do adiantamento/);
    const botao = screen.getByRole("button", { name: "Registrar pagamento" });
    expect(campo).toHaveValue("100,00");
    expect(screen.getByRole("dialog")).toHaveTextContent(/A entregar.*200,00/);
    fireEvent.change(campo, { target: { value: "100,01" } });
    expect(botao).toBeDisabled();
    fireEvent.change(campo, { target: { value: "abc" } });
    expect(botao).toBeDisabled();
    fireEvent.change(campo, { target: { value: "" } });
    expect(botao).toBeEnabled();
    fireEvent.change(campo, { target: { value: "40" } });
    expect(screen.getByRole("dialog")).toHaveTextContent(/fica para a próxima.*60,00/);
    fireEvent.click(botao);
    fireEvent.click(botao);
    await waitFor(() => expect(pagar).toHaveBeenCalledTimes(1));
    expect(pagar).toHaveBeenCalledWith(4000);
  });
  it("adiantamento maior que a comissão: propõe só até o total", () => {
    render(
      <PagarComAdiantamento
        pagamento={{ ...pagamento, saldo: 90000 }}
        onFechar={vi.fn()}
        onPagar={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/Descontar do adiantamento/)).toHaveValue("300,00");
    expect(screen.getByRole("dialog")).toHaveTextContent(/fica para a próxima.*600,00/);
  });
});

it("o profissional vê o próprio saldo, os adiantamentos e os acertos, sem botão nenhum", async () => {
  const { saldo_cents, adiantamentos, baixas } = EQUIPE[0];
  mocks.respostas.brizu_meus_adiantamentos = ok({ saldo_cents, adiantamentos, baixas });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MeusAdiantamentos loja="loja" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Falta descontar")).toBeInTheDocument();
  expect(screen.getByText(/Desconto na comissão/)).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});

it("no caixa: diz quanto saiu e voltou, sem nome; sem adiantamento, nada; falhou, avisa", async () => {
  mocks.respostas.brizu_adiantamentos_no_caixa = ok({
    saiu_cents: 10000,
    voltou_cents: 2500,
  });
  const { container, unmount } = render(<AdiantamentosNoCaixa sessao="s" />);
  await waitFor(() => expect(container).toHaveTextContent(/saíram.*100,00.*voltaram.*25,00/));
  unmount();
  mocks.respostas.brizu_adiantamentos_no_caixa = {
    data: null,
    error: { message: "conte_primeiro" },
  };
  render(<AdiantamentosNoCaixa sessao="s" />);
  expect(await screen.findByText(/Não foi possível mostrar o valor/)).toBeInTheDocument();
});
