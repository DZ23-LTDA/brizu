import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = {
  id: string;
  centavos: number;
  situacao: "pending" | "paid";
  pacote?: unknown;
  desfeita?: boolean;
  concluido_por?: string | null;
  concluido_em?: string | null;
  sem_chegada?: boolean;
  devolvido_centavos?: number;
  diferenca_de?: string;
  questionamentos?: unknown[];
};

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-b" } as { id: string } | null,
  // o "banco": por loja, um profissional e as comissões dele
  lojas: {} as Record<string, { nome: string; linhas: Linha[] }>,
  pedidos: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  // troca a resposta das próximas chamadas de uma rotina
  responder: {} as Record<string, Array<() => unknown>>,
  from: vi.fn(),
  chave: { data: null, error: null } as { data: unknown; error: unknown },
  toastOk: vi.fn(),
  toastErro: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: mocks.shop }) }));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastOk, error: mocks.toastErro, info: mocks.toastInfo },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const somar = (linhas: Linha[]) => linhas.reduce((soma, l) => soma + l.centavos, 0);

const questionada = (l: Linha) => (l.questionamentos?.length ?? 0) > 0;

function banco(nome: string, args: Record<string, unknown>) {
  if (nome === "dz23_pay_commissions") {
    const ids = args._commission_ids as string[];
    for (const { linhas } of Object.values(mocks.lojas))
      for (const l of linhas) if (ids.includes(l.id)) l.situacao = "paid";
    return { data: ids.map((id) => ({ id, status: "paid" })), error: null };
  }
  if (nome === "brizu_sem_comissao_da_loja")
    return { data: { por_motivo: [], pedidos: [] }, error: null };
  if (nome === "brizu_servicos_sem_quem_fez") return { data: { total: 0, itens: [] }, error: null };
  const { nome: profissional, linhas } = mocks.lojas[(args._shop_id as string) ?? "shop-b"];
  const pendentes = linhas.filter((l) => l.situacao === "pending");
  const pagas = linhas.filter((l) => l.situacao === "paid");
  if (nome === "brizu_comissoes_resumo") {
    return {
      data: {
        ate: "2026-12-24T12:00:00+00:00",
        pendente_centavos: somar(pendentes),
        profissionais: linhas.length
          ? [
              {
                id: `prof-${args._shop_id}`,
                nome: profissional,
                pendentes: pendentes.length,
                pendente_centavos: somar(pendentes),
                pagas: pagas.length,
                pago_centavos: somar(pagas),
                questionadas: linhas.filter(questionada).length,
                pendentes_questionadas: pendentes.filter(questionada).length,
                pendentes_com_devolucao: pendentes.filter((l) => l.devolvido_centavos).length,
              },
            ]
          : [],
      },
      error: null,
    };
  }
  if (nome === "brizu_comissoes_lista") {
    const todas =
      args._situacao === "questioned"
        ? linhas.filter(questionada)
        : args._situacao === "paid"
          ? pagas
          : pendentes;
    const inicio = args._antes_id ? todas.findIndex((l) => l.id === args._antes_id) + 1 : 0;
    const itens = todas.slice(inicio, inicio + (args._limite as number));
    return {
      data: {
        itens: itens.map((l) => ({
          questionamentos: [],
          ...l,
          atendimento: null,
          criada_em: "01/12/2026 09:00",
          paga_em: l.situacao === "paid" ? "02/12/2026 09:00" : null,
        })),
        proximo:
          inicio + itens.length < todas.length
            ? { antes_de: "2026-12-01T12:00:00+00:00", antes_id: itens.at(-1)!.id }
            : null,
      },
      error: null,
    };
  }
  if (nome === "brizu_comissoes_pagar_todas") {
    if (args._quantidade !== pendentes.length || args._total_centavos !== somar(pendentes))
      return { data: null, error: { code: "P0001", message: "comissoes_mudaram" } };
    for (const l of pendentes) l.situacao = "paid";
    return { data: { pagas: pendentes.length }, error: null };
  }
  if (nome === "brizu_definir_comissao_em_pacote") return { data: args._ligada, error: null };
  if (nome === "brizu_manter_comissao" || nome === "brizu_corrigir_comissao") {
    for (const l of linhas ?? []) l.questionamentos = [];
    return { data: { ok: true, diferenca_centavos: null }, error: null };
  }
  throw new Error(`rotina inesperada: ${nome}`);
}

vi.mock("@/components/gorjetas/gorjetas-a-entregar", () => ({ GorjetasAEntregar: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // a tela não lê nem grava comissões na tabela: só pelas rotinas
    from: mocks.from,
    rpc: async (nome: string, args: Record<string, unknown>) => {
      mocks.pedidos.push({ nome, args });
      const trocada = mocks.responder[nome]?.shift();
      return trocada ? trocada() : banco(nome, args);
    },
  },
}));

await import("@/routes/_authenticated/admin/comissoes");

const linhas = (n: number, prefixo = "c"): Linha[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefixo}${i + 1}`,
    centavos: 1000 + i,
    situacao: "pending",
  }));
const chamadas = (nome: string) => mocks.pedidos.filter((p) => p.nome === nome);
const cair = () => {
  throw new TypeError("Failed to fetch");
};
const reais = (centavos: number) =>
  (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).slice(3);

async function confirmarPagarTudo() {
  fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Registrar pagamento" }));
}

describe("pagamento de comissões", () => {
  beforeEach(() => {
    mocks.shop = { id: "shop-b" };
    mocks.lojas = { "shop-b": { nome: "Ana", linhas: linhas(2) } };
    mocks.pedidos = [];
    mocks.responder = {};
    mocks.from.mockReset();
    // a única leitura direta da tela: a chave da comissão em pacote
    mocks.from.mockImplementation(() => {
      const q = { select: () => q, eq: () => q, single: async () => mocks.chave };
      return q;
    });
    mocks.chave = { data: { comissao_em_pacote: true }, error: null };
    mocks.toastOk.mockReset();
    mocks.toastErro.mockReset();
    mocks.toastInfo.mockReset();
  });

  it("com 1.200 pendentes, mostra e paga o total das 1.200, e a lista abre em páginas", async () => {
    const todas = linhas(1200);
    const total = somar(todas);
    mocks.lojas["shop-b"].linhas = todas;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText("1200 pendente(s)")).toBeInTheDocument();
    expect(screen.getAllByText(new RegExp(reais(total).replace(/\./g, "\\.")))).toHaveLength(2);
    expect(await screen.findAllByRole("button", { name: "Pagar" })).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Ver mais" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Pagar" })).toHaveLength(40));

    fireEvent.click(screen.getByRole("button", { name: /Pagar tudo/ }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo).toHaveTextContent("1200 comissões de Ana");
    expect(dialogo).toHaveTextContent(reais(total));
    fireEvent.click(within(dialogo).getByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalledTimes(1));
    expect(chamadas("brizu_comissoes_pagar_todas").map((c) => c.args)).toEqual([
      {
        _shop_id: "shop-b",
        _professional_id: "prof-shop-b",
        _ate: "2026-12-24T12:00:00+00:00",
        _quantidade: 1200,
        _total_centavos: total,
      },
    ]);
    expect(await screen.findByText("Sem pendências.")).toBeInTheDocument();
    expect(mocks.from.mock.calls).toEqual([["shops"]]);
  });

  it("conta que mudou: nada é pago, o diálogo mostra o total novo e a nova confirmação paga", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("2 comissões de Ana");
    mocks.lojas["shop-b"].linhas.push({ id: "tarde", centavos: 5000, situacao: "pending" });
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A conta mudou e nada foi pago");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("3 comissões de Ana");
    expect(mocks.toastOk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalledTimes(1));
  });

  it("pagas por outra aba: fecha a confirmação e avisa, sem dizer que pagou agora", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    await screen.findByRole("alertdialog");
    for (const l of mocks.lojas["shop-b"].linhas) l.situacao = "paid";
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() => expect(mocks.toastInfo).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it("Pagar tudo que falha mantém a confirmação aberta com o aviso, e dá para tentar de novo", async () => {
    mocks.responder = { brizu_comissoes_pagar_todas: [cair] };
    const Tela = mocks.componente!;
    render(<Tela />);
    await confirmarPagarTudo();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Registrar pagamento" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(chamadas("brizu_comissoes_pagar_todas")).toHaveLength(2);
  });

  it("Pagar uma: só ela sai, e as páginas já abertas ficam", async () => {
    mocks.lojas["shop-b"].linhas = linhas(50);
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "Ver mais" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Pagar" })).toHaveLength(40));
    fireEvent.click(screen.getAllByRole("button", { name: "Pagar" })[30]);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Pagar" })).toHaveLength(39));
    expect(chamadas("dz23_pay_commissions").map((c) => c.args)).toEqual([
      { _commission_ids: ["c31"] },
    ]);
    expect(screen.getByText("49 pendente(s)")).toBeInTheDocument();
  });

  it("recusa da RPC (ex.: comissão cancelada) vira erro, sem aviso de sucesso", async () => {
    mocks.responder = {
      dz23_pay_commissions: [
        () => ({ data: null, error: { message: "canceled commission cannot be paid" } }),
      ],
    };
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Pagar" }))[0]);
    await waitFor(() =>
      // o texto em inglês do banco nunca chega à tela
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "Não foi possível pagar as comissões. Tente de novo.",
      ),
    );
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it("falha de rede ao pagar uma devolve o botão e avisa", async () => {
    mocks.responder = { dz23_pay_commissions: [cair] };
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Pagar" }))[0]);
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "Não foi possível falar com o servidor. Confira a lista e tente de novo.",
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Pagar" })[0]).not.toBeDisabled(),
    );
    expect(mocks.toastOk).not.toHaveBeenCalled();
  });

  it("leitura que falha nunca vira lista vazia nem R$ 0,00, e dá para tentar de novo", async () => {
    mocks.responder = {
      brizu_comissoes_resumo: [() => ({ data: null, error: { message: "permission denied" } })],
    };
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível carregar as comissões.",
    );
    expect(screen.queryByText(/Nenhuma comissão/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0,00/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Ana")).toBeInTheDocument();
  });

  it("página que falha mantém o que já veio e tenta a MESMA página de novo", async () => {
    mocks.lojas["shop-b"].linhas = linhas(30);
    const Tela = mocks.componente!;
    render(<Tela />);
    const mais = await screen.findByRole("button", { name: "Ver mais" });
    mocks.responder = { brizu_comissoes_lista: [cair] };
    fireEvent.click(mais);
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Pagar" })).toHaveLength(30));
    const cursores = chamadas("brizu_comissoes_lista").map((c) => c.args._antes_id);
    expect(cursores).toEqual([undefined, "c20", "c20"]);
  });

  it("pagamento que termina depois da troca A→B não traz as comissões da A de volta", async () => {
    mocks.lojas = {
      "shop-a": { nome: "Ana da A", linhas: linhas(1, "a") },
      "shop-b": { nome: "Bia da B", linhas: linhas(1, "b") },
    };
    mocks.shop = { id: "shop-a" };
    let terminar: (v: unknown) => void = () => {};
    mocks.responder = {
      brizu_comissoes_pagar_todas: [() => new Promise((resolve) => (terminar = resolve))],
    };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    await confirmarPagarTudo();
    await waitFor(() => expect(chamadas("brizu_comissoes_pagar_todas")).toHaveLength(1));

    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    expect(await screen.findByText("Bia da B")).toBeInTheDocument();
    // a confirmação era da A: some na troca
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    terminar({ data: { pagas: 1 }, error: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Ana da A")).not.toBeInTheDocument();
    expect(screen.getByText("Bia da B")).toBeInTheDocument();
  });

  it("voltar à loja A não reabre sozinho o diálogo de pagamento", async () => {
    mocks.lojas = {
      "shop-a": { nome: "Ana da A", linhas: linhas(1, "a") },
      "shop-b": { nome: "Bia da B", linhas: linhas(1, "b") },
    };
    mocks.shop = { id: "shop-a" };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    await screen.findByRole("alertdialog");
    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    await screen.findByText("Bia da B");
    mocks.shop = { id: "shop-a" };
    rerender(<Tela />);
    await screen.findByText("Ana da A");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("na troca A→B, nada da A fica visível enquanto a B carrega", async () => {
    mocks.lojas = { "shop-a": { nome: "Ana da A", linhas: linhas(1, "a") } };
    mocks.shop = { id: "shop-a" };
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    expect(await screen.findByText("Ana da A")).toBeInTheDocument();

    mocks.responder = { brizu_comissoes_resumo: [() => new Promise(() => {})] };
    mocks.shop = { id: "shop-b" };
    rerender(<Tela />);
    expect(screen.queryByText("Ana da A")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pagar/ })).not.toBeInTheDocument();
  });

  it("a dona vê quem concluiu e se faltou o registro da chegada; sem registro, nenhum nome", async () => {
    mocks.lojas["shop-b"].linhas = [
      {
        id: "c1",
        centavos: 2000,
        situacao: "pending",
        concluido_por: "Rita",
        concluido_em: "05/01/2027 09:10",
        sem_chegada: true,
      },
      { id: "c2", centavos: 3000, situacao: "pending", concluido_por: null, sem_chegada: false },
    ];
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findAllByText(/^Concluído por/)).toHaveLength(1);
    expect(screen.getByText("Concluído por Rita, 05/01/2027 09:10")).toBeInTheDocument();
    expect(screen.getAllByText("Sem chegada registrada")).toHaveLength(1);
  });

  it("a sessão de pacote mostra a origem, e a paga desfeita fica marcada", async () => {
    const pacote = { nome: "Corte", sessao: 2, sessoes: 4, base_centavos: 5000, percentual: 40 };
    mocks.lojas["shop-b"].linhas = [
      { id: "p1", centavos: 2000, situacao: "pending", pacote },
      { id: "c1", centavos: 3000, situacao: "pending", pacote: null, desfeita: false },
      { id: "p2", centavos: 2000, situacao: "paid", pacote, desfeita: true },
    ];
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(
      await screen.findAllByText(/Sessão 2 de 4 do pacote Corte: 40% de R\$\s50,00/),
    ).toHaveLength(1);
    expect(screen.queryByText(/atendimento desfeito/)).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Pagas (1)" }), { button: 0 });
    expect(
      await screen.findByText("Comissão já paga de um atendimento desfeito"),
    ).toBeInTheDocument();
  });

  it("dinheiro devolvido ao cliente aparece na linha e antes de Pagar tudo, sem travar", async () => {
    mocks.lojas["shop-b"].linhas = [
      { id: "c1", centavos: 2000, situacao: "pending", devolvido_centavos: 1500 },
      { id: "c2", centavos: 3000, situacao: "pending", devolvido_centavos: 0 },
    ];
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(
      await screen.findAllByText(/R\$\s15,00 devolvidos ao cliente neste atendimento/),
    ).toHaveLength(1);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "1 destas comissões é de atendimento com dinheiro devolvido ao cliente.",
    );
    expect(screen.getByRole("button", { name: "Registrar pagamento" })).toBeEnabled();
  });

  it("a chave liga e desliga a comissão em pacote; recusada, volta ao que estava", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    const chave = await screen.findByRole("switch", { name: "Comissão em sessão de pacote" });
    await waitFor(() => expect(chave).toBeEnabled());
    expect(chave).toBeChecked();
    fireEvent.click(chave);
    await waitFor(() => expect(chave).not.toBeChecked());
    expect(chamadas("brizu_definir_comissao_em_pacote").map((c) => c.args)).toEqual([
      { _shop_id: "shop-b", _ligada: false },
    ]);
    mocks.responder["brizu_definir_comissao_em_pacote"] = [
      () => ({ data: null, error: { code: "42501", message: "shop_read_only" } }),
    ];
    await waitFor(() => expect(chave).toBeEnabled());
    fireEvent.click(chave);
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalledTimes(1));
    expect(chave).not.toBeChecked();
  });

  it("sem conseguir ler a chave, avisa e tenta de novo, e as comissões seguem na tela", async () => {
    mocks.chave = { data: null, error: { message: "fora" } };
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText(/regra de comissão dos pacotes/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Pagar tudo/ })).toBeEnabled();
    mocks.chave = { data: { comissao_em_pacote: false }, error: null };
    fireEvent.click(screen.getByRole("button", { name: /Tentar/ }));
    await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
    expect(screen.getByRole("switch")).not.toBeChecked();
  });
});

describe("comissões questionadas", () => {
  const pergunta = {
    id: 7,
    situacao: "aberto",
    motivo: "servico",
    texto: "Fiz corte e barba",
    aberto_em: "20/12/2026",
    resposta: null,
    respondido_em: null,
    respondido_por: null,
    antes_centavos: null,
    depois_centavos: null,
    desfeito: false,
  };
  const abrirQuestionadas = async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Questionadas (1)" }), {
      button: 0,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Responder" }));
    return screen.findByRole("dialog");
  };

  beforeEach(() => {
    mocks.shop = { id: "shop-b" };
    mocks.lojas = {
      "shop-b": {
        nome: "Ana",
        linhas: [
          { id: "c1", centavos: 2000, situacao: "pending", questionamentos: [pergunta] },
          { id: "c2", centavos: 3000, situacao: "paid" },
        ],
      },
    };
    mocks.pedidos = [];
    mocks.responder = {};
    mocks.toastOk.mockReset();
  });

  it("a aba mostra a pergunta; manter exige explicação e a tira da lista", async () => {
    const dialogo = await abrirQuestionadas();
    expect(dialogo).toHaveTextContent(
      "Questionada em 20/12/2026: O serviço está errado. Fiz corte e barba",
    );
    const manter = within(dialogo).getByRole("button", { name: "Manter o valor" });
    expect(manter).toBeDisabled();
    fireEvent.change(within(dialogo).getByLabelText("Explique a decisão"), {
      target: { value: "A barba foi de outra pessoa" },
    });
    fireEvent.click(manter);
    expect(await screen.findByText("Nenhuma à espera de resposta.")).toBeInTheDocument();
    expect(chamadas("brizu_manter_comissao").map((c) => c.args)).toEqual([
      { _questionamento_id: 7, _resposta: "A barba foi de outra pessoa" },
    ]);
  });

  it("corrigir manda o valor certo em centavos; recusa fica no diálogo e nada se perde", async () => {
    mocks.responder["brizu_corrigir_comissao"] = [
      () => ({ data: { ok: false, code: "mesmo_valor" }, error: null }),
    ];
    const dialogo = await abrirQuestionadas();
    const corrigir = within(dialogo).getByRole("button", { name: "Corrigir" });
    fireEvent.change(within(dialogo).getByLabelText(/Valor certo/), { target: { value: "35,50" } });
    expect(corrigir).toBeDisabled();
    fireEvent.change(within(dialogo).getByLabelText("Explique a decisão"), {
      target: { value: "Faltava a barba" },
    });
    fireEvent.click(corrigir);
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(
      "Este já é o valor da comissão.",
    );
    fireEvent.click(corrigir);
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalledWith("Comissão corrigida."));
    expect(chamadas("brizu_corrigir_comissao").at(-1)!.args).toEqual({
      _commission_id: "c1",
      _centavos: 3550,
      _resposta: "Faltava a barba",
    });
  });

  it("na paga, avisa que a linha não muda e diz a diferença criada", async () => {
    mocks.responder["brizu_corrigir_comissao"] = [
      () => ({ data: { ok: true, diferenca_centavos: 500 }, error: null }),
    ];
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Pagas (1)" }), { button: 0 });
    fireEvent.click(await screen.findByRole("button", { name: "Corrigir" }));
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo).toHaveTextContent(/foi paga por R\$\s30,00.*comissão nova, a pagar/);
    expect(within(dialogo).queryByRole("button", { name: "Manter o valor" })).toBeNull();
    fireEvent.change(within(dialogo).getByLabelText(/Valor certo/), { target: { value: "35" } });
    fireEvent.change(within(dialogo).getByLabelText("Explique a decisão"), {
      target: { value: "Faltaram R$ 5" },
    });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Corrigir" }));
    await waitFor(() =>
      expect(String(mocks.toastOk.mock.calls[0]?.[0])).toMatch(/Diferença de R\$\s5,00 criada/),
    );
  });

  it("a diferença já paga não oferece corrigir: a conta é da comissão original", async () => {
    mocks.lojas["shop-b"].linhas[1].diferenca_de = "20/12/2026";
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Pagas (1)" }), { button: 0 });
    expect(await screen.findByText("Diferença da comissão de 20/12/2026")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Corrigir" })).toBeNull();
  });

  it("Pagar tudo avisa que há questionada, e não trava", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: /Pagar tudo/ }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "1 destas comissões está questionada e ainda sem resposta.",
    );
    expect(screen.getByRole("button", { name: "Registrar pagamento" })).toBeEnabled();
  });
});
