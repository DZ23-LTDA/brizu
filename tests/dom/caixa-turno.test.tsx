import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Passar o turno do caixa (item 1.216, migração 20261124003539). O banco decide quem pode e o que cada um vê; aqui se
// prova a tela: contar antes de saber, explicar a diferença, escolher quem recebe, conferir sem ver o valor de quem
// passou, e o que a gestão lê no dia. O banco é prova de tests/sql/passar-o-turno.sql.
type Linha = Record<string, unknown>;
const mocks = vi.hoisted(() => ({
  sessoes: [] as Linha[],
  movimentos: [] as Linha[],
  colunas: {} as Record<string, string>,
  turnos: null as unknown,
  erroDosTurnos: null as unknown,
  respostas: {} as Record<string, unknown>,
  pedidos: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => [],
}));
const LOJA = vi.hoisted(() => ({ id: "loja-a", timezone: "America/Sao_Paulo" }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: LOJA, shopId: LOJA.id, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.sucesso, error: mocks.erro, warning: vi.fn() },
}));
vi.mock("@/components/gorjetas/gorjetas-no-caixa", () => ({ GorjetasNoCaixa: () => null }));
vi.mock("@/components/adiantamentos/adiantamentos-no-caixa", () => ({
  AdiantamentosNoCaixa: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["order", "limit", "in", "eq"]) q[m] = () => q;
      q.select = (colunas: string) => {
        mocks.colunas[tabela] = colunas;
        return q;
      };
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({
          data: tabela === "cash_register_sessions" ? mocks.sessoes : mocks.movimentos,
          error: null,
        }).then(ok);
      return q;
    },
    rpc: (nome: string, args: Record<string, unknown>) => {
      mocks.pedidos.push({ nome, args });
      if (nome === "brizu_turnos_do_caixa")
        return Promise.resolve({ data: mocks.turnos, error: mocks.erroDosTurnos });
      const r = mocks.respostas[nome];
      if (r === "cai") return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve({ data: r, error: null });
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/caixa");

const sessao = (mais: Linha = {}): Linha => ({
  id: "s1",
  status: "open",
  opened_at: "2026-12-28T12:00:00Z",
  closed_at: null,
  opening_amount_cents: 10000,
  closing_amount_cents: null,
  expected_amount_cents: null,
  difference_cents: null,
  ...mais,
});
const turno = (mais: Linha = {}): Linha => ({
  id: "s1",
  aberto: true,
  dia: "2026-12-28",
  de_outro_dia: false,
  meu: true,
  de_quem: "Ana Souza",
  passado_por: null,
  contado_por: null,
  aguarda: false,
  conferido_por: null,
  explicacao: null,
  observacao: null,
  motivos: {},
  passagem: null,
  contagens: null,
  primeira_contagem_cents: null,
  pode_receber: [
    { conta: "bia", nome: "Bia Lima", voce: false },
    { conta: "sem", nome: null, voce: false },
  ],
  ...mais,
});
const turnoFechado = (mais: Linha = {}) => turno({ aberto: false, pode_receber: [], ...mais });
const lista = (turnos: Linha[], mais: Linha = {}) => ({ gestao: false, turnos, dias: [], ...mais });
const pedidos = (nome: string) => mocks.pedidos.filter((p) => p.nome === nome).map((p) => p.args);

beforeEach(() => {
  mocks.sessoes = [sessao()];
  mocks.movimentos = [];
  mocks.turnos = lista([turno()]);
  mocks.erroDosTurnos = null;
  mocks.respostas = {};
  mocks.pedidos = [];
  mocks.sucesso.mockClear();
  mocks.erro.mockClear();
});
afterEach(cleanup);

async function abrirTela() {
  const Tela = Route.options.component as ComponentType;
  render(<Tela />);
  await act(async () => {});
}
const clicar = (nome: string, onde: HTMLElement = document.body) =>
  act(async () => {
    fireEvent.click(within(onde).getByRole("button", { name: nome }));
  });
const dialogo = () => screen.getByRole("dialog");
const textoDe = (el: HTMLElement) => el.textContent!.replace(/\u00a0/g, " ");
const botao = (nome: string) =>
  within(dialogo()).getByRole("button", { name: nome }) as HTMLButtonElement;

async function contar(valor: string) {
  fireEvent.change(within(dialogo()).getByLabelText("Valor contado (R$)"), {
    target: { value: valor },
  });
  await clicar("Conferir", dialogo());
}

describe("a observação do caixa", () => {
  afterEach(() => window.sessionStorage.clear());

  async function contarParaFechar() {
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 10000 };
    mocks.respostas.dz23_close_cash_session = [
      { ok: true, expected_cents: 10000, difference_cents: 0, reason: null },
    ];
    await abrirTela();
    await clicar("Fechar caixa");
    fireEvent.change(within(dialogo()).getByLabelText("Valor conferido (R$)"), {
      target: { value: "100,00" },
    });
    await clicar("Conferir", dialogo());
  }

  it("vem dos turnos: a tabela não entrega a coluna, e pedir tudo falharia", async () => {
    mocks.turnos = lista([turno({ observacao: "troco da manhã" })]);
    await abrirTela();
    expect(screen.getByText("troco da manhã")).toBeTruthy();
    expect(mocks.colunas.cash_register_sessions).toContain("difference_cents");
    expect(mocks.colunas.cash_register_sessions).not.toMatch(/notes|\*/);
  });

  it("apagada no fechamento, vai vazia: sem texto, o banco guarda a que já existe", async () => {
    mocks.turnos = lista([turno({ observacao: "troco da manhã" })]);
    await contarParaFechar();
    fireEvent.change(within(dialogo()).getByDisplayValue("troco da manhã"), {
      target: { value: " " },
    });
    await clicar("Fechar caixa", dialogo());
    expect(pedidos("dz23_close_cash_session")[0]).toMatchObject({ _notes: "" });
  });

  it("com os turnos fora do ar, fecha sem apagar a que a tela não conhece", async () => {
    mocks.erroDosTurnos = { message: "fora do ar" };
    await contarParaFechar();
    await clicar("Fechar caixa", dialogo());
    expect(pedidos("dz23_close_cash_session")[0]!._notes).toBeUndefined();
  });

  it("na aba do suporte, diz que está oculta", async () => {
    await abrirTela();
    expect(document.body.textContent).not.toContain("Observação oculta para o suporte");
    cleanup();
    window.sessionStorage.setItem("brizu-suporte", "1");
    await abrirTela();
    expect(document.body.textContent).toContain("Observação oculta para o suporte");
  });
});

const AVISO_SEM_TEXTOS = "Não foi possível carregar os motivos e as observações. Tente de novo.";

describe("o motivo da sangria", () => {
  afterEach(() => window.sessionStorage.clear());
  const sangria = { kind: "sangria", amount_cents: 300, created_at: "2026-12-28T13:00:00Z" };

  beforeEach(() => {
    mocks.movimentos = [
      { ...sangria, id: "m1", session_id: "s1" },
      { ...sangria, id: "m2", session_id: "s1", amount_cents: 700 },
    ];
  });

  it("vem dos turnos, no movimento certo, e a tabela não é pedida inteira", async () => {
    mocks.turnos = lista([turno({ motivos: { m2: "pagou o motoboy" } })]);
    await abrirTela();
    const linhas = screen.getAllByText("sangria").map((e) => textoDe(e.parentElement!));
    expect(linhas).toEqual(["sangria", "sangriapagou o motoboy"]);
    expect(mocks.colunas.cash_movements).toContain("amount_cents");
    expect(mocks.colunas.cash_movements).not.toMatch(/reason|\*/);
    expect(document.body.textContent).not.toContain("Motivo oculto");
  });

  it("com os turnos fora do ar, o valor fica, a tela avisa e tenta de novo", async () => {
    mocks.turnos = lista([turno({ motivos: { m2: "pagou o motoboy" } })]);
    mocks.erroDosTurnos = { message: "fora do ar" };
    await abrirTela();
    expect(textoDe(document.body)).toContain("R$ 7,00");
    expect(textoDe(screen.getByRole("alert"))).toContain(AVISO_SEM_TEXTOS);

    mocks.erroDosTurnos = null;
    await clicar("Tentar de novo");
    expect(await screen.findByText("pagou o motoboy")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("na aba do suporte, os turnos fora do ar não prometem um texto que ele não lê", async () => {
    window.sessionStorage.setItem("brizu-suporte", "1");
    mocks.erroDosTurnos = { message: "fora do ar" };
    await abrirTela();
    expect(textoDe(document.body)).toContain("R$ 7,00");
    expect(document.body.textContent).not.toContain(AVISO_SEM_TEXTOS);
  });

  it("na aba do suporte, diz que está oculto", async () => {
    window.sessionStorage.setItem("brizu-suporte", "1");
    await abrirTela();
    expect(screen.getByText("Motivo oculto para o suporte")).toBeTruthy();
  });
});

describe("passar o turno", () => {
  it("antes de contar: avisa das formas, não mostra o esperado e não deixa passar", async () => {
    await abrirTela();
    await clicar("Passar o turno");
    expect(textoDe(dialogo())).toContain(
      "Conte o dinheiro do caixa e digite o valor. O esperado aparece depois.",
    );
    expect(textoDe(dialogo())).toContain(
      "Confira as formas de pagamento antes de passar. Depois, a forma de pagamento das vendas deste turno não pode mais ser corrigida.",
    );
    expect(textoDe(dialogo())).not.toContain("Quem recebe o caixa?");
    expect(within(dialogo()).queryByRole("button", { name: "Passar o turno" })).toBeNull();
    expect(pedidos("brizu_contar_caixa")).toEqual([]);
  });

  it("com diferença: diz quanto falta, exige explicação e quem recebe, e manda tudo", async () => {
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 9000 };
    mocks.respostas.brizu_passar_o_caixa = { ok: true, id: "s2", esperado_cents: 9000 };
    await abrirTela();
    await clicar("Passar o turno");
    await contar("85,00");
    expect(pedidos("brizu_contar_caixa")).toEqual([{ _session_id: "s1", _contado_cents: 8500 }]);
    expect(textoDe(dialogo())).toContain("Faltam R$ 5,00.");
    expect(botao("Passar o turno").disabled).toBe(true);
    fireEvent.click(within(dialogo()).getByRole("radio", { name: "Bia Lima" }));
    expect(
      within(dialogo()).getByRole("radio", { name: "Pessoa sem nome cadastrado" }),
    ).toBeTruthy();
    expect(botao("Passar o turno").disabled).toBe(true);
    fireEvent.change(within(dialogo()).getByLabelText("Explique a diferença para continuar."), {
      target: { value: "troco errado" },
    });
    await clicar("Passar o turno", dialogo());
    expect(pedidos("brizu_passar_o_caixa")).toEqual([
      { _session_id: "s1", _contado_cents: 8500, _para: "bia", _explicacao: "troco errado" },
    ]);
    expect(mocks.sucesso).toHaveBeenCalledWith(
      "Turno passado para Bia Lima. Falta Bia Lima conferir o dinheiro.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    // a lista é relida
    expect(pedidos("brizu_turnos_do_caixa")).toHaveLength(2);
  });

  it("sem diferença não pede explicação; sobra é dita por extenso", async () => {
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 9000 };
    await abrirTela();
    await clicar("Passar o turno");
    await contar("90,00");
    expect(textoDe(dialogo())).toContain("Sem diferença.");
    expect(within(dialogo()).queryByRole("textbox", { name: /explique/i })).toBeNull();
    fireEvent.click(within(dialogo()).getByRole("radio", { name: "Bia Lima" }));
    expect(botao("Passar o turno").disabled).toBe(false);
    await clicar("Contar de novo", dialogo());
    expect(textoDe(dialogo())).not.toContain("Sem diferença.");
    await contar("91,00");
    expect(textoDe(dialogo())).toContain("Sobram R$ 1,00.");
  });

  it("entrou venda depois da contagem: mostra a diferença nova e pede a explicação", async () => {
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 9000 };
    mocks.respostas.brizu_passar_o_caixa = { ok: false, code: "EXPLIQUE", esperado_cents: 14000 };
    await abrirTela();
    await clicar("Passar o turno");
    await contar("90,00");
    fireEvent.click(within(dialogo()).getByRole("radio", { name: "Bia Lima" }));
    await clicar("Passar o turno", dialogo());
    expect(textoDe(dialogo())).toContain("Faltam R$ 50,00.");
    expect(within(dialogo()).getByLabelText("Explique a diferença para continuar.")).toBeTruthy();
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("a diferença sumiu antes de passar: a explicação antiga não vai junto", async () => {
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 9000 };
    mocks.respostas.brizu_passar_o_caixa = { ok: false, code: "EXPLIQUE", esperado_cents: 8500 };
    await abrirTela();
    await clicar("Passar o turno");
    await contar("85,00");
    fireEvent.click(within(dialogo()).getByRole("radio", { name: "Bia Lima" }));
    fireEvent.change(within(dialogo()).getByLabelText("Explique a diferença para continuar."), {
      target: { value: "troco errado" },
    });
    await clicar("Passar o turno", dialogo());
    mocks.respostas.brizu_passar_o_caixa = { ok: true, id: "s2", esperado_cents: 8500 };
    await clicar("Passar o turno", dialogo());
    expect(pedidos("brizu_passar_o_caixa").map((p) => p._explicacao)).toEqual(["troco errado", ""]);
  });

  it("a resposta se perde: fecha, relê a lista e diz para conferir antes de repetir", async () => {
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 9000 };
    mocks.respostas.brizu_passar_o_caixa = "cai";
    await abrirTela();
    await clicar("Passar o turno");
    await contar("90,00");
    fireEvent.click(within(dialogo()).getByRole("radio", { name: "Bia Lima" }));
    await clicar("Passar o turno", dialogo());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.erro.mock.calls[0]![0]).toContain("Confira a lista antes de tentar de novo.");
    expect(pedidos("brizu_turnos_do_caixa")).toHaveLength(2);
  });

  it.each([
    ["não há a quem passar", lista([turno({ pode_receber: [] })]), null],
    ["os turnos não foram lidos", null, { message: "boom" }],
  ])("%s: sem o botão, e fechar o caixa continua", async (_caso, turnos, erro) => {
    mocks.turnos = turnos;
    mocks.erroDosTurnos = erro;
    await abrirTela();
    expect(screen.queryByRole("button", { name: "Passar o turno" })).toBeNull();
    expect(screen.getByRole("button", { name: "Fechar caixa" })).toBeTruthy();
  });

  it("a gestão pode assumir o caixa de quem não está", async () => {
    mocks.turnos = lista(
      [turno({ meu: false, pode_receber: [{ conta: "dona", nome: "Rosa Reis", voce: true }] })],
      { gestao: true },
    );
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 0 };
    mocks.respostas.brizu_passar_o_caixa = { ok: true, id: "s2", esperado_cents: 0 };
    await abrirTela();
    await clicar("Passar o turno");
    await contar("0,00");
    fireEvent.click(within(dialogo()).getByRole("radio", { name: "Rosa Reis (você)" }));
    await clicar("Passar o turno", dialogo());
    expect(mocks.sucesso).toHaveBeenCalledWith("O caixa agora está com você.");
  });
});

it("ao passar, a recusa da contagem diz o motivo, e a lista é relida", async () => {
  mocks.respostas.brizu_contar_caixa = { ok: false, code: "CAIXA_FECHADO" };
  await abrirTela();
  await clicar("Passar o turno");
  await contar("90,00");
  expect(mocks.erro).toHaveBeenCalledWith("Este caixa já foi fechado. A lista foi atualizada.");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pedidos("brizu_turnos_do_caixa")).toHaveLength(2);
});

it("sem ler os turnos e sem caixa aberto à vista, não oferece abrir outro", async () => {
  mocks.sessoes = [];
  mocks.erroDosTurnos = { message: "boom" };
  await abrirTela();
  expect(screen.queryByRole("button", { name: /abrir caixa/i })).toBeNull();
  expect(textoDe(document.body)).not.toContain("Nenhuma sessão registrada");
  expect(textoDe(document.body)).toContain("Não foi possível conferir as sessões de caixa.");
});

describe("conferir o caixa recebido", () => {
  beforeEach(() => {
    // o banco não entrega a linha a quem ainda vai conferir: ela traz o valor contado por quem passou
    mocks.sessoes = [];
    mocks.turnos = lista([
      turno({ aguarda: true, de_quem: "Bia Lima", passado_por: "Ana Souza", pode_receber: [] }),
    ]);
  });

  it("chama para contar, sem o valor de quem passou e sem oferecer abrir outro caixa", async () => {
    await abrirTela();
    expect(textoDe(document.body)).toContain(
      "Ana Souza passou o caixa para você. Conte o dinheiro para conferir.",
    );
    expect(screen.queryByRole("button", { name: "Abrir caixa" })).toBeNull();
    expect(textoDe(document.body)).not.toContain("R$");
    expect(textoDe(document.body)).not.toContain("Nenhuma sessão registrada");
  });

  it("valor igual: conferido", async () => {
    mocks.respostas.brizu_conferir_o_caixa = { ok: true, esperado_cents: 8500 };
    await abrirTela();
    await clicar("Conferir o caixa");
    await contar("85,00");
    expect(pedidos("brizu_conferir_o_caixa")).toEqual([
      { _session_id: "s1", _contado_cents: 8500 },
    ]);
    expect(mocks.sucesso).toHaveBeenCalledWith("Conferido.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("valor diferente: mostra os dois, sem acusar, e não deixa contar outra vez", async () => {
    mocks.respostas.brizu_conferir_o_caixa = { ok: true, esperado_cents: 8500 };
    await abrirTela();
    await clicar("Conferir o caixa");
    await contar("80,00");
    expect(textoDe(dialogo())).toContain(
      "Você contou R$ 80,00; o esperado era R$ 85,00. Os dois valores ficaram registrados para a gestão.",
    );
    expect(within(dialogo()).queryByRole("button", { name: "Conferir" })).toBeNull();
    await clicar("Entendi", dialogo());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pedidos("brizu_turnos_do_caixa")).toHaveLength(2);
  });

  it("os colegas veem que falta conferir; só a gestão confere pela pessoa", async () => {
    mocks.sessoes = [sessao()];
    const t = turno({ aguarda: true, meu: false, de_quem: "Bia Lima", pode_receber: [] });
    mocks.turnos = lista([t]);
    await abrirTela();
    expect(textoDe(document.body)).toContain("Falta Bia Lima conferir o dinheiro.");
    expect(screen.queryByRole("button", { name: "Conferir o caixa" })).toBeNull();
    cleanup();
    mocks.turnos = lista([t], { gestao: true });
    await abrirTela();
    expect(screen.getByRole("button", { name: "Conferir o caixa" })).toBeTruthy();
  });

  it("na tela dos colegas e da gestão, o valor de quem passou só aparece depois da conferência", async () => {
    mocks.sessoes = [sessao({ opening_amount_cents: 12345, aguarda_conferencia: true })];
    const t = turno({ aguarda: true, meu: false, de_quem: "Bia Lima", pode_receber: [] });
    for (const gestao of [false, true]) {
      mocks.turnos = lista([t], { gestao });
      await abrirTela();
      expect(textoDe(document.body)).not.toContain("123,45");
      cleanup();
    }
    // nem quando os turnos não foram lidos
    mocks.erroDosTurnos = { message: "boom" };
    await abrirTela();
    expect(textoDe(document.body)).not.toContain("123,45");
    cleanup();
    mocks.erroDosTurnos = null;
    mocks.sessoes = [sessao({ opening_amount_cents: 12345, aguarda_conferencia: false })];
    mocks.turnos = lista([{ ...t, aguarda: false }]);
    await abrirTela();
    expect(textoDe(document.body)).toContain("R$ 123,45");
  });

  it("a gestão que recebeu também não vê o valor antes de contar", async () => {
    mocks.sessoes = [sessao({ opening_amount_cents: 12345 })];
    mocks.turnos = lista([turno({ aguarda: true, passado_por: "Ana Souza" })], { gestao: true });
    await abrirTela();
    expect(textoDe(document.body)).toContain("Ana Souza passou o caixa para você.");
    expect(textoDe(document.body)).not.toContain("123,45");
  });
});

describe("fechar um caixa ainda não conferido", () => {
  const AVISO =
    "Você ainda não conferiu o dinheiro que recebeu. Confira antes, para saber se a diferença veio da passagem.";

  it("quem recebeu: oferece conferir antes, e deixa fechar assim mesmo", async () => {
    mocks.sessoes = [];
    mocks.turnos = lista([turno({ aguarda: true, passado_por: "Ana Souza", pode_receber: [] })]);
    mocks.respostas.dz23_close_cash_session = {
      ok: true,
      expected_cents: 9000,
      difference_cents: -500,
      reason: null,
    };
    await abrirTela();
    await clicar("Fechar caixa");
    expect(textoDe(dialogo())).toContain(AVISO);
    await clicar("Conferir agora", dialogo());
    expect(within(dialogo()).getByLabelText("Valor contado (R$)")).toBeTruthy();
    await clicar("Cancelar", dialogo());
    await clicar("Fechar caixa");
    await clicar("Fechar assim mesmo", dialogo());
    fireEvent.change(within(dialogo()).getByLabelText("Valor conferido (R$)"), {
      target: { value: "85,00" },
    });
    await clicar("Conferir", dialogo());
    // o banco recusaria a contagem de quem não conferiu: a tela nem pede, e diz quando a diferença aparece
    expect(pedidos("brizu_contar_caixa")).toEqual([]);
    expect(textoDe(dialogo())).toContain(
      "O banco calcula no fechamento e mostra a diferença em seguida.",
    );
    expect(textoDe(dialogo())).not.toContain("Não foi possível");
    expect(within(dialogo()).queryByRole("button", { name: /tentar de novo/i })).toBeNull();
    await clicar("Fechar caixa", dialogo());
    expect(pedidos("dz23_close_cash_session")).toMatchObject([
      { _session_id: "s1", _closing_amount_cents: 8500 },
    ]);
  });

  it.each([
    ["a gestão pode conferir ou fechar", true],
    ["a colega da recepção só pode fechar", false],
  ])("outra pessoa: %s", async (_caso, gestao) => {
    mocks.sessoes = [sessao({ aguarda_conferencia: true })];
    mocks.turnos = lista(
      [turno({ aguarda: true, meu: false, de_quem: "Bia Lima", pode_receber: [] })],
      { gestao },
    );
    mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 9000 };
    await abrirTela();
    await clicar("Fechar caixa");
    expect(textoDe(dialogo())).toContain("Falta Bia Lima conferir o dinheiro.");
    expect(!!within(dialogo()).queryByRole("button", { name: "Conferir agora" })).toBe(gestao);
    await clicar("Fechar assim mesmo", dialogo());
    fireEvent.change(within(dialogo()).getByLabelText("Valor conferido (R$)"), {
      target: { value: "85,00" },
    });
    await clicar("Conferir", dialogo());
    expect(pedidos("brizu_contar_caixa")).toHaveLength(1);
    expect(textoDe(dialogo())).toContain("Esperado em caixa: R$ 90,00");
  });

  it("caixa já conferido: vai direto ao fechamento", async () => {
    await abrirTela();
    await clicar("Fechar caixa");
    expect(within(dialogo()).getByLabelText("Valor conferido (R$)")).toBeTruthy();
  });
});

describe("os turnos do dia", () => {
  const fechada = (id: string, mais: Linha = {}) =>
    sessao({
      id,
      status: "closed",
      closed_at: "2026-12-28T20:00:00Z",
      closing_amount_cents: 8500,
      expected_amount_cents: 9000,
      difference_cents: -500,
      ...mais,
    });

  it("a gestão lê quem contou, a explicação, a passagem e a soma do dia", async () => {
    mocks.sessoes = [
      fechada("s2", {
        closing_amount_cents: 7000,
        expected_amount_cents: 7000,
        difference_cents: 0,
      }),
      fechada("s1"),
    ];
    mocks.turnos = lista(
      [
        turnoFechado({
          id: "s2",
          de_quem: "Bia Lima",
          contado_por: "Bia Lima",
          passagem: { contado_cents: 8300, esperado_cents: 8500 },
        }),
        turnoFechado({
          contado_por: "Rosa Reis",
          explicacao: "troco errado",
          contagens: 2,
          primeira_contagem_cents: 8000,
        }),
      ],
      {
        gestao: true,
        dias: [
          {
            dia: "2026-12-28",
            fechados: 2,
            abertos: 0,
            diferenca_cents: -500,
            passagem_cents: -200,
          },
        ],
      },
    );
    await abrirTela();
    const t = textoDe(document.body);
    expect(t).toContain("28/12/2026: 2 turnos. Faltam R$ 7,00.");
    expect(t).toContain("Turno de Ana Souza. Quem contou: Rosa Reis.");
    expect(t).toContain("Explicação: troco errado");
    expect(t).toContain("Contou 2 vezes. Na primeira, R$ 80,00.");
    expect(t).toContain(
      "Diferença na passagem: contou R$ 83,00 e o esperado era R$ 85,00. Faltam R$ 2,00. Não foi atribuída a ninguém.",
    );
    expect(t).not.toContain("Saldo estimado");
    expect(screen.getAllByText("Contado")).toHaveLength(2);
  });

  it("um turno só no dia: sem a soma, como antes", async () => {
    mocks.sessoes = [fechada("s1")];
    mocks.turnos = lista([turnoFechado({ contado_por: "Ana Souza" })], {
      gestao: true,
      dias: [
        { dia: "2026-12-28", fechados: 1, abertos: 0, diferenca_cents: -500, passagem_cents: 0 },
      ],
    });
    await abrirTela();
    expect(textoDe(document.body)).not.toContain("1 turno");
    expect(textoDe(document.body)).toContain("Turno de Ana Souza.");
  });

  it("virou o dia com o turno aberto: diz desde quando, e a soma avisa que falta fechar", async () => {
    mocks.sessoes = [sessao({ id: "s2" }), fechada("s1")];
    mocks.turnos = lista(
      [
        turno({ id: "s2", dia: "2026-12-27", de_outro_dia: true }),
        turnoFechado({ dia: "2026-12-27" }),
      ],
      {
        gestao: true,
        dias: [
          { dia: "2026-12-27", fechados: 1, abertos: 1, diferenca_cents: -500, passagem_cents: 0 },
        ],
      },
    );
    await abrirTela();
    const t = textoDe(document.body);
    expect(t).toContain("Este turno começou em 27/12/2026 e continua aberto.");
    expect(t).toContain("27/12/2026: 2 turnos, 1 ainda aberto. Faltam R$ 5,00 nos que fecharam.");
  });

  it("quem recebeu nunca conferiu: fica escrito no turno fechado", async () => {
    mocks.sessoes = [fechada("s1")];
    mocks.turnos = lista(
      [turnoFechado({ aguarda: true, de_quem: "Bia Lima", contado_por: "Rosa Reis" })],
      { gestao: true },
    );
    await abrirTela();
    expect(textoDe(document.body)).toContain("Bia Lima não conferiu o dinheiro que recebeu.");
  });
});

it("no fim do dia, a diferença convida a explicar, sem obrigar", async () => {
  mocks.respostas.brizu_contar_caixa = { ok: true, esperado_cents: 9000 };
  await abrirTela();
  await clicar("Fechar caixa");
  fireEvent.change(within(dialogo()).getByLabelText("Valor conferido (R$)"), {
    target: { value: "85,00" },
  });
  expect(within(dialogo()).queryByLabelText("Quer explicar a diferença?")).toBeNull();
  await clicar("Conferir", dialogo());
  expect(within(dialogo()).getByLabelText("Quer explicar a diferença?")).toBeTruthy();
  expect(botao("Fechar caixa").disabled).toBe(false);
});
