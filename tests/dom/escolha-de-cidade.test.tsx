// R58 F0.2b: a tela que pergunta "onde?" em /sou-cliente quando a URL não tem estado e
// cidade. Não lista estabelecimentos; a pessoa segue por atalho, pelo campo ou pela localização.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), sugerir: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => ({ options: {} }),
}));
vi.mock("@/lib/marketplace/cidades-do-catalogo.functions", () => ({
  buscarSugestoesDeCidade: mocks.sugerir,
}));
vi.mock("@/components/marketplace/indicar-salao", () => ({
  IndicarSalao: (p: { cidadeNome: string; uf: string | null }) => (
    <div data-testid="indicar">
      {p.cidadeNome}|{p.uf ?? "sem-uf"}
    </div>
  ),
}));

import { EscolhaDeCidade } from "@/components/catalog/escolha-de-cidade";
import type { DadosDaEscolha } from "@/lib/marketplace/escolha-de-cidade.functions";
import type { BuscaDaRota } from "@/lib/marketplace/sou-cliente-carga";

const SEM_FILTRO: BuscaDaRota = {
  q: "",
  uf: "",
  cidade: "",
  bairro: "",
  servico: "",
  disponibilidade: "",
  data: "",
};
const ESCOLHA: DadosDaEscolha = {
  disponivel: true,
  atalhos: [
    { uf: "SP", cidade: "São Paulo" },
    { uf: "DF", cidade: "Brasília" },
  ],
  estados: ["DF", "SP"],
  doEstado: [],
  comONome: [],
  paginas: [],
};

type Props = Parameters<typeof EscolhaDeCidade>[0];
function montar(props: Partial<Props> = {}) {
  const aoUsarLocalizacao = vi.fn();
  render(
    <EscolhaDeCidade
      busca={SEM_FILTRO}
      motivo="sem-lugar"
      escolha={ESCOLHA}
      aoUsarLocalizacao={aoUsarLocalizacao}
      {...props}
    />,
  );
  // o campo se chama "Outra cidade" quando há cidade lembrada neste aparelho
  return {
    aoUsarLocalizacao,
    campo: screen.getByRole("combobox", { name: /^(Sua|Outra) cidade$/ }),
  };
}

/** Digita e deixa a espera da digitação (200 ms) passar. */
async function digitar(campo: HTMLElement, texto: string) {
  // a lista de sugestões só abre com o foco no campo
  fireEvent.focus(campo);
  fireEvent.change(campo, { target: { value: texto } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
  mocks.navigate.mockReset();
  mocks.sugerir.mockReset();
  mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [] });
});
afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("escolha de cidade: primeira tela, sem lugar", () => {
  it("um h1, o campo, a localização, os ramos e os atalhos; nenhuma lista de estabelecimentos", () => {
    montar();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Encontre onde agendar");
    expect(screen.getByRole("button", { name: "Usar minha localização" })).toBeInTheDocument();
    expect(
      screen.getByText("Usamos sua localização só para ordenar por distância; ela não fica salva."),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "O que você procura?" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Cidades com mais estabelecimentos" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/estabelecimentos? encontrados?/)).toBeNull();
    expect(screen.queryByRole("form", { name: "Filtros do catálogo" })).toBeNull();
    // o foco não é jogado no campo (não abre o teclado sozinho no celular)
    expect(screen.getByRole("combobox", { name: "Sua cidade" })).not.toHaveFocus();
  });

  it("os atalhos são links para estado + cidade, sem número", () => {
    montar();
    const atalho = screen.getByRole("link", { name: "São Paulo, SP" });
    expect(atalho).toHaveAttribute("href", "/sou-cliente?uf=SP&cidade=S%C3%A3o+Paulo");
    expect(screen.getByRole("link", { name: "Brasília, DF" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d+\s+(estabelecimentos|perfis|lojas)/);
  });

  it('"Ver por estado" lista os estados com cidade, por nome, cada um levando às cidades dele', () => {
    montar({ busca: { ...SEM_FILTRO, servico: "Corte" } });
    const estados = screen.getByText("Ver por estado").closest("details")!;
    expect(within(estados).getByRole("link", { name: "São Paulo" })).toHaveAttribute(
      "href",
      "/sou-cliente?uf=SP&servico=Corte",
    );
    expect(within(estados).getByRole("link", { name: "Distrito Federal" })).toBeInTheDocument();
  });

  it("um ramo marcado segue junto nos atalhos; desmarcar tira", () => {
    montar();
    const ramo = screen.getByRole("button", { name: "Barbearia" });
    expect(ramo).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(ramo);
    expect(ramo).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Barbearia em qual cidade?",
    );
    expect(screen.getByRole("link", { name: "Brasília, DF" })).toHaveAttribute(
      "href",
      "/sou-cliente?q=Barbearia&uf=DF&cidade=Bras%C3%ADlia",
    );
    fireEvent.click(ramo);
    expect(ramo).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("link", { name: "Brasília, DF" })).toHaveAttribute(
      "href",
      "/sou-cliente?uf=DF&cidade=Bras%C3%ADlia",
    );
  });
});

describe("escolha de cidade: o campo", () => {
  it("o indicador de foco é o anel da caixa; o campo não guarda o halo da regra de base", () => {
    const { campo } = montar();
    // a regra de base de :focus-visible põe um halo de 2 px na cor da página; num campo sem
    // contorno próprio ele não aparece e passava por indicador (1,00:1 medido na qa/)
    expect(campo).toHaveClass("focus-visible:shadow-none");
    expect(campo).toHaveClass("outline-none");
    const caixa = campo.closest("[cmdk-root]");
    expect(caixa).toHaveClass("focus-within:ring-2", "focus-within:ring-ring");
    // e o campo tem nome para o leitor de tela (o rótulo do Command)
    expect(campo).toHaveAccessibleName("Sua cidade");
  });

  it("sugere depois de 2 letras e da pausa na digitação; escolher vai para estado + cidade", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar({ busca: { ...SEM_FILTRO, servico: "Corte", data: "2099-01-01" } });
    fireEvent.focus(campo);
    fireEvent.change(campo, { target: { value: "c" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.sugerir).not.toHaveBeenCalled();
    fireEvent.change(campo, { target: { value: "ca" } });
    fireEvent.change(campo, { target: { value: "cam" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(mocks.sugerir).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    // um pedido só, do texto mais recente, sem o campo de estado quando não há estado
    expect(mocks.sugerir.mock.calls).toEqual([[{ data: { texto: "cam" } }]]);
    const opcao = screen.getByRole("option", { name: /Campinas, São Paulo/ });
    fireEvent.click(opcao);
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/sou-cliente",
      search: expect.objectContaining({
        uf: "SP",
        cidade: "Campinas",
        servico: "Corte",
        data: "2099-01-01",
      }),
    });
  });

  it('"Nome, UF" com Enter funciona fora das sugestões', async () => {
    const { campo } = montar();
    await digitar(campo, "Xis do Norte, mg");
    expect(mocks.sugerir).toHaveBeenLastCalledWith({ data: { texto: "Xis do Norte", uf: "MG" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/sou-cliente",
      search: expect.objectContaining({ uf: "MG", cidade: "Xis do Norte" }),
    });
  });

  it("estado pela metade não some com as sugestões nem diz que a cidade não existe", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    await digitar(campo, "Campinas, S");
    expect(mocks.sugerir).toHaveBeenLastCalledWith({ data: { texto: "Campinas" } });
    expect(screen.getByRole("option", { name: /Campinas/ })).toBeInTheDocument();
    expect(screen.queryByText(/Ainda não há estabelecimentos/)).toBeNull();
  });

  it("limite de ritmo ou lista indisponível: sem sugestões, e o Enter com estado segue funcionando", async () => {
    for (const estado of ["limite", "indisponivel"]) {
      mocks.navigate.mockReset();
      mocks.sugerir.mockResolvedValue({ estado, cidades: [] });
      const { campo } = montar();
      await digitar(campo, "Campinas SP");
      expect(screen.queryAllByRole("option")).toHaveLength(0);
      expect(screen.queryByText(/Ainda não há estabelecimentos/)).toBeNull();
      fireEvent.keyDown(campo, { key: "Enter" });
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/sou-cliente",
        search: expect.objectContaining({ uf: "SP", cidade: "Campinas" }),
      });
      cleanup();
      // o Enter escolheu a cidade, e ela ficou lembrada: a próxima volta começa do zero
      window.localStorage.clear();
    }
  });

  it("pedido de sugestões que falha não derruba a tela", async () => {
    mocks.sugerir.mockRejectedValue(new Error("rede"));
    const { campo } = montar();
    await digitar(campo, "Campinas");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(campo).toBeInTheDocument();
  });

  it("só o nome, sem sugestão: avisa, oferece as saídas e o Enter pergunta o estado", async () => {
    const { campo } = montar();
    await digitar(campo, "Xis");
    expect(screen.getByText("Ainda não há estabelecimentos em “Xis”.")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Ver cidades por estado" })).toBeInTheDocument();
    fireEvent.keyDown(campo, { key: "Enter" });
    expect(mocks.navigate).not.toHaveBeenCalled();
    const estado = screen.getByLabelText("Em qual estado fica Xis?");
    expect(within(estado).getAllByRole("option")).toHaveLength(28);
    fireEvent.change(estado, { target: { value: "GO" } });
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/sou-cliente",
      search: expect.objectContaining({ uf: "GO", cidade: "Xis" }),
    });
  });

  it('sem sugestão: "Indicar um estabelecimento" abre o convite com o nome digitado', async () => {
    const { campo } = montar();
    await digitar(campo, "Xis");
    expect(screen.queryByTestId("indicar")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Indicar um estabelecimento em Xis" }));
    expect(screen.getByTestId("indicar")).toHaveTextContent("Xis|sem-uf");
  });

  it("enquanto busca, mostra o esqueleto e avisa o leitor de tela uma vez", async () => {
    let soltar!: (v: unknown) => void;
    mocks.sugerir.mockReturnValue(new Promise((r) => (soltar = r)));
    const { campo } = montar();
    await digitar(campo, "Camp");
    expect(screen.getAllByText("Carregando cidades…")).toHaveLength(1);
    await act(async () => {
      soltar({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    });
    expect(screen.queryByText("Carregando cidades…")).toBeNull();
    expect(screen.getByRole("option", { name: /Campinas/ })).toBeInTheDocument();
  });

  it("o esqueleto tem a altura da última resposta: a lista não encolhe quando ela chega", async () => {
    const linhas = () =>
      screen
        .getByText("Carregando cidades…")
        .parentElement!.querySelectorAll('[aria-hidden="true"]');
    let soltar!: (v: unknown) => void;
    mocks.sugerir.mockImplementation(() => new Promise((r) => (soltar = r)));
    const { campo } = montar();
    await digitar(campo, "Ca");
    // antes da primeira resposta: uma linha, da altura de uma opção
    expect(linhas()).toHaveLength(1);
    expect(linhas()[0]).toHaveClass("h-11");
    await act(async () => {
      soltar({
        estado: "ok",
        cidades: ["Cajamar", "Campinas", "Capivari"].map((cidade) => ({ uf: "SP", cidade })),
      });
    });
    await digitar(campo, "Cam");
    expect(linhas()).toHaveLength(3);
  });

  it("aberta ou com resposta nova, a lista é trazida para dentro da janela, sem rolar além", async () => {
    const rolar = vi.spyOn(Element.prototype, "scrollIntoView");
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    const painel = screen.getByRole("listbox", { name: "Cidades sugeridas" }).parentElement!;
    const doPainel = () => rolar.mock.contexts.filter((c) => c === painel).length;
    expect(doPainel()).toBe(0);
    await digitar(campo, "Camp");
    expect(doPainel()).toBeGreaterThan(0);
    expect(rolar.mock.calls[rolar.mock.contexts.indexOf(painel)]).toEqual([{ block: "nearest" }]);
    rolar.mockRestore();
  });

  it("resposta de um texto antigo não troca as sugestões do texto novo", async () => {
    const soltar: ((v: unknown) => void)[] = [];
    mocks.sugerir.mockImplementation(() => new Promise((r) => soltar.push(r)));
    const { campo } = montar();
    await digitar(campo, "Camp");
    await digitar(campo, "Sant");
    await act(async () => {
      soltar[1]!({ estado: "ok", cidades: [{ uf: "SP", cidade: "Santos" }] });
      soltar[0]!({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    });
    expect(screen.getByRole("option", { name: /Santos/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Campinas/ })).toBeNull();
  });
});

describe("escolha de cidade: o que veio no link", () => {
  it("termo sem lugar: o título pergunta a cidade e o termo vira marca removível", () => {
    montar({ busca: { ...SEM_FILTRO, q: "corte", data: "2099-01-01" } });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Corte em qual cidade?");
    expect(screen.getByRole("link", { name: "Remover corte da busca" })).toHaveAttribute(
      "href",
      "/sou-cliente?data=2099-01-01",
    );
    // o nome traz a data que a marca mostra (WCAG 2.5.3)
    const dia = screen.getByRole("link", { name: /^Remover .*01\/01.* da busca$/ });
    expect(dia).toHaveAttribute("href", "/sou-cliente?q=corte");
    expect(dia).toHaveAccessibleName(`Remover ${dia.textContent!.toLowerCase()} da busca`);
    // o termo segue junto para a cidade escolhida
    expect(screen.getByRole("link", { name: "Brasília, DF" })).toHaveAttribute(
      "href",
      "/sou-cliente?q=corte&uf=DF&cidade=Bras%C3%ADlia&data=2099-01-01",
    );
  });

  it("termo longo não vai para o título", () => {
    montar({ busca: { ...SEM_FILTRO, q: "x".repeat(41) } });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Em qual cidade\?$/);
  });

  it("só o estado: as cidades dele, sugestões só dele e Trocar estado", async () => {
    const { campo } = montar({
      busca: { ...SEM_FILTRO, uf: "sp", q: "corte" },
      motivo: "estado",
      escolha: { ...ESCOLHA, doEstado: [{ uf: "SP", cidade: "Americana" }] },
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Em qual cidade de São Paulo?",
    );
    expect(
      screen.getByRole("heading", { name: "Cidades de São Paulo com estabelecimentos" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Americana, SP" })).toHaveAttribute(
      "href",
      "/sou-cliente?q=corte&uf=SP&cidade=Americana",
    );
    expect(screen.getByRole("link", { name: "Trocar estado" })).toHaveAttribute(
      "href",
      "/sou-cliente?q=corte",
    );
    await digitar(campo, "Amer");
    expect(mocks.sugerir).toHaveBeenLastCalledWith({ data: { texto: "Amer", uf: "SP" } });
  });

  it("só a cidade, em mais de um estado: pergunta qual", () => {
    montar({
      busca: { ...SEM_FILTRO, cidade: "Campinas" },
      motivo: "qual-cidade",
      escolha: {
        ...ESCOLHA,
        comONome: [
          { uf: "GO", cidade: "Campinas" },
          { uf: "SP", cidade: "Campinas" },
        ],
      },
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Qual Campinas?");
    const opcoes = screen.getByRole("list", { name: "Cidades com o nome Campinas" });
    expect(within(opcoes).getByRole("link", { name: "Campinas, GO" })).toHaveAttribute(
      "href",
      "/sou-cliente?uf=GO&cidade=Campinas",
    );
  });

  it("só a cidade, em nenhum estado: diz que ainda não há, com as saídas de sempre", () => {
    montar({ busca: { ...SEM_FILTRO, cidade: "Xis" }, motivo: "qual-cidade" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Ainda não há estabelecimentos em “Xis”",
    );
    expect(screen.getByRole("button", { name: "Usar minha localização" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "São Paulo, SP" })).toBeInTheDocument();
  });

  it("cidade sem estabelecimento: as cidades do mesmo estado e o convite para indicar", () => {
    montar({
      busca: { ...SEM_FILTRO, uf: "sp", cidade: "Xis" },
      motivo: "cidade-vazia",
      escolha: { ...ESCOLHA, doEstado: [{ uf: "SP", cidade: "Campinas" }] },
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Ainda não há estabelecimentos em Xis, SP",
    );
    expect(
      screen.getByRole("heading", { name: "Cidades de São Paulo com estabelecimentos" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Campinas, SP" })).toBeInTheDocument();
    expect(screen.getByTestId("indicar")).toHaveTextContent("Xis|SP");
  });
});

describe("escolha de cidade: localização, erro e rede", () => {
  it("o botão passa a vez para a localização", () => {
    const { aoUsarLocalizacao } = montar();
    fireEvent.click(screen.getByRole("button", { name: "Usar minha localização" }));
    expect(aoUsarLocalizacao).toHaveBeenCalledTimes(1);
  });

  it("localização que falhou: a mensagem aparece, o foco vai para o campo e dá para tentar de novo", () => {
    const aviso =
      "Você não liberou a localização. Libere nas configurações do navegador ou busque pela cidade.";
    const { campo, aoUsarLocalizacao } = montar({ avisoDaLocalizacao: aviso });
    expect(screen.getByText(aviso)).toBeInTheDocument();
    expect(campo).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Tentar a localização de novo" }));
    expect(aoUsarLocalizacao).toHaveBeenCalledTimes(1);
    // nunca um beco: campo, atalhos e estados continuam na tela
    expect(screen.getByRole("link", { name: "São Paulo, SP" })).toBeInTheDocument();
    expect(screen.getByText("Ver por estado")).toBeInTheDocument();
  });

  it("sem a lista de cidades: avisa e oferece tentar de novo; o campo e a localização seguem", () => {
    const { campo } = montar({
      busca: { ...SEM_FILTRO, q: "corte" },
      escolha: {
        disponivel: false,
        atalhos: [],
        estados: [],
        doEstado: [],
        comONome: [],
        paginas: [],
      },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Não deu para carregar as cidades agora.");
    expect(screen.getByRole("link", { name: "Tentar de novo" })).toHaveAttribute(
      "href",
      "/sou-cliente?q=corte",
    );
    expect(campo).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Usar minha localização" })).toBeInTheDocument();
    expect(screen.queryByText("Ver por estado")).toBeNull();
  });

  it("sem conexão: avisa; com a rede de volta o aviso some", async () => {
    let ligada = false;
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => ligada });
    try {
      montar();
      expect(screen.getByText(/^Sem conexão\./)).toBeInTheDocument();
      ligada = true;
      await act(async () => void window.dispatchEvent(new Event("online")));
      expect(screen.queryByText(/^Sem conexão\./)).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, "onLine");
    }
  });
});

describe("escolha de cidade: a lista de sugestões flutua e fecha", () => {
  const painel = () => screen.getByRole("listbox", { name: "Cidades sugeridas" }).parentElement!;

  it("abre presa ao campo, por cima da página, só com o foco nele", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    expect(painel()).toHaveClass("hidden");
    await digitar(campo, "Camp");
    expect(painel()).not.toHaveClass("hidden");
    // flutua: fora do fluxo, logo abaixo da caixa do campo (nada abaixo se mexe)
    expect(painel()).toHaveClass("absolute", "top-full", "z-20");
    expect(painel().parentElement).toHaveClass("relative", "overflow-visible");
    fireEvent.blur(campo);
    expect(painel()).toHaveClass("hidden");
    fireEvent.focus(campo);
    expect(painel()).not.toHaveClass("hidden");
  });

  it("o clique numa opção não tira o foco do campo antes de valer", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    await digitar(campo, "Camp");
    const apertar = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    screen.getByRole("option", { name: /Campinas/ }).dispatchEvent(apertar);
    expect(apertar.defaultPrevented).toBe(true);
  });

  it("Esc recolhe a lista; digitar de novo abre", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    await digitar(campo, "Camp");
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(painel()).toHaveClass("hidden");
    // sem novo foco: só a digitação reabre
    fireEvent.change(campo, { target: { value: "Campi" } });
    expect(painel()).not.toHaveClass("hidden");
  });

  it("recolhida pelo Esc, o Enter vale pelo texto, nunca por uma opção escondida", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    await digitar(campo, "Camp");
    fireEvent.keyDown(campo, { key: "Escape" });
    fireEvent.keyDown(campo, { key: "Enter" });
    // "Camp" não tem estado: a tela pergunta, em vez de ir para a Campinas que estava escondida
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Em qual estado fica Camp?")).toBeInTheDocument();
  });

  it("recolhida pelo Esc, a seta ou a volta ao campo mostram a lista de novo", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    await digitar(campo, "Camp");
    fireEvent.keyDown(campo, { key: "Escape" });
    fireEvent.keyDown(campo, { key: "ArrowDown" });
    expect(painel()).not.toHaveClass("hidden");
    fireEvent.keyDown(campo, { key: "Escape" });
    fireEvent.blur(campo);
    fireEvent.focus(campo);
    expect(painel()).not.toHaveClass("hidden");
  });
});

describe("escolha de cidade: a cidade lembrada neste aparelho", () => {
  const CHAVE = "brizu:cidade-da-busca";
  const bloco = () => document.getElementById("onde-a-cidade")!;
  const continuar = () => bloco().querySelector<HTMLAnchorElement>("[data-continuar]")!;

  it("primeira visita: nada de Continuar, e o campo se chama Sua cidade", () => {
    montar();
    expect(bloco()).not.toHaveAttribute("data-lembrada");
    expect(continuar()).toHaveClass("hidden");
    expect(continuar()).not.toHaveAttribute("href");
    expect(screen.getByRole("combobox", { name: "Sua cidade" })).toBeInTheDocument();
  });

  it("quem volta: Continuar em X como ação principal, levando o que a URL traz", () => {
    window.localStorage.setItem(CHAVE, JSON.stringify({ uf: "SP", cidade: "Campinas" }));
    render(
      <EscolhaDeCidade
        busca={{ ...SEM_FILTRO, q: "corte", data: "2099-01-01" }}
        motivo="sem-lugar"
        escolha={ESCOLHA}
        aoUsarLocalizacao={vi.fn()}
      />,
    );
    expect(bloco()).toHaveAttribute("data-lembrada");
    expect(continuar()).toHaveTextContent("Continuar em Campinas, SP");
    expect(continuar()).toHaveAttribute(
      "href",
      "/sou-cliente?q=corte&uf=SP&cidade=Campinas&data=2099-01-01",
    );
    // o link aparece pela marca do bloco, e o campo passa a se chamar Outra cidade
    expect(continuar()).toHaveClass("group-data-[lembrada]:inline-flex");
    expect(screen.getByRole("combobox", { name: "Outra cidade" })).toBeInTheDocument();
  });

  it("escolher uma cidade (atalho, sugestão ou resposta) grava só estado e nome", async () => {
    mocks.sugerir.mockResolvedValue({ estado: "ok", cidades: [{ uf: "SP", cidade: "Campinas" }] });
    const { campo } = montar();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
    // o jsdom não navega: o clique vale (o React grava), a troca de página é barrada aqui
    document.addEventListener("click", (e) => e.preventDefault(), { once: true });
    fireEvent.click(screen.getByRole("link", { name: "Brasília, DF" }));
    expect(JSON.parse(window.localStorage.getItem(CHAVE)!)).toEqual({
      uf: "DF",
      cidade: "Brasília",
    });
    await digitar(campo, "Camp");
    fireEvent.click(screen.getByRole("option", { name: /Campinas/ }));
    expect(JSON.parse(window.localStorage.getItem(CHAVE)!)).toEqual({
      uf: "SP",
      cidade: "Campinas",
    });
    expect(window.localStorage.length).toBe(1);
  });

  it("usar a localização não grava nada", () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Usar minha localização" }));
    expect(window.localStorage.length).toBe(0);
  });

  it("cidade que voltou sem nenhum estabelecimento deixa de ser lembrada", () => {
    window.localStorage.setItem(CHAVE, JSON.stringify({ uf: "SP", cidade: "Xis" }));
    montar({ busca: { ...SEM_FILTRO, uf: "sp", cidade: "xis" }, motivo: "cidade-vazia" });
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
    expect(bloco()).not.toHaveAttribute("data-lembrada");
    // e o script da primeira pintura nem entra nessa tela
    expect(document.querySelector("header script")).toBeNull();
  });

  it("em Qual Campinas? as respostas são a ação principal: sem Continuar disputando", () => {
    window.localStorage.setItem(CHAVE, JSON.stringify({ uf: "SP", cidade: "Santos" }));
    montar({
      busca: { ...SEM_FILTRO, cidade: "Campinas" },
      motivo: "qual-cidade",
      escolha: {
        ...ESCOLHA,
        comONome: [
          { uf: "GO", cidade: "Campinas" },
          { uf: "SP", cidade: "Campinas" },
        ],
      },
    });
    expect(bloco()).not.toHaveAttribute("data-lembrada");
    expect(document.querySelector("header script")).toBeNull();
    // a cidade lembrada continua guardada; só não é oferecida nesta tela
    expect(JSON.parse(window.localStorage.getItem(CHAVE)!)).toEqual({ uf: "SP", cidade: "Santos" });
    // escolher uma resposta passa a lembrar dela
    document.addEventListener("click", (e) => e.preventDefault(), { once: true });
    fireEvent.click(screen.getByRole("link", { name: "Campinas, GO" }));
    expect(JSON.parse(window.localStorage.getItem(CHAVE)!)).toEqual({
      uf: "GO",
      cidade: "Campinas",
    });
  });

  it("dado estranho no armazenamento é ignorado", () => {
    for (const ruim of ["{", '{"uf":"ZZ","cidade":"Xis"}', '{"uf":"SP","cidade":"  "}', '"SP"']) {
      window.localStorage.setItem(CHAVE, ruim);
      montar();
      expect(bloco()).not.toHaveAttribute("data-lembrada");
      cleanup();
    }
  });

  it("o script da primeira pintura mostra o mesmo que o React, antes de ele acordar", () => {
    // HTML como o servidor entrega: sem cidade (o servidor não conhece o aparelho)
    montar({ busca: { ...SEM_FILTRO, servico: "Barba" } });
    const script = document.querySelector("header script")!.textContent!;
    expect(bloco()).not.toHaveAttribute("data-lembrada");
    window.localStorage.setItem(CHAVE, JSON.stringify({ uf: "sp", cidade: " Campinas " }));
    // a URL crua não entra no endereço: vale a busca que o servidor validou e escreveu no link
    window.history.replaceState(null, "", "/sou-cliente?servico=Outro&q=cru&data=ontem");
    new Function(script)();
    expect(bloco()).toHaveAttribute("data-lembrada");
    expect(continuar()).toHaveTextContent("Continuar em Campinas, SP");
    const doScript = continuar().getAttribute("href");
    expect(doScript).toBe("/sou-cliente?uf=SP&cidade=Campinas&servico=Barba");
    // o React, com a mesma cidade e a mesma busca, monta exatamente o mesmo endereço
    cleanup();
    montar({ busca: { ...SEM_FILTRO, servico: "Barba" } });
    expect(continuar().getAttribute("href")).toBe(doScript);
  });

  it("nome com espaços nas pontas: o script e o React aceitam o mesmo (apara antes de medir)", () => {
    const cemLetras = "x".repeat(100);
    window.localStorage.setItem(CHAVE, JSON.stringify({ uf: "SP", cidade: `   ${cemLetras}   ` }));
    montar();
    // o React aceita (100 letras depois de aparar)...
    expect(continuar()).toHaveTextContent(`Continuar em ${cemLetras}, SP`);
    const doReact = continuar().getAttribute("href");
    cleanup();
    // ...e o script também, com o mesmo endereço
    window.localStorage.removeItem(CHAVE);
    montar();
    const script = document.querySelector("header script")!.textContent!;
    window.localStorage.setItem(CHAVE, JSON.stringify({ uf: "SP", cidade: `   ${cemLetras}   ` }));
    new Function(script)();
    expect(bloco()).toHaveAttribute("data-lembrada");
    expect(continuar().getAttribute("href")).toBe(doReact);
  });

  it("o script não faz nada com dado estranho nem sem armazenamento", () => {
    montar();
    const script = document.querySelector("header script")!.textContent!;
    // inclui o nome que só fica longo demais DEPOIS de aparado igual ao React: 101 letras
    const longo = JSON.stringify({ uf: "SP", cidade: ` ${"x".repeat(101)} ` });
    for (const ruim of [
      "{",
      '{"uf":"ZZ","cidade":"Xis"}',
      '{"uf":"SP","cidade":""}',
      "null",
      longo,
    ]) {
      window.localStorage.setItem(CHAVE, ruim);
      new Function(script)();
      expect(bloco()).not.toHaveAttribute("data-lembrada");
    }
    window.localStorage.clear();
    new Function(script)();
    expect(bloco()).not.toHaveAttribute("data-lembrada");
  });
});

describe("escolha de cidade: páginas das cidades", () => {
  const PAGINAS = [{ uf: "DF", cidade: "Brasília", caminho: "/buscar/df/brasilia" }];

  it("sem lugar: links comuns para as páginas, com nome e estado", () => {
    montar({ escolha: { ...ESCOLHA, paginas: PAGINAS } });
    const nav = screen.getByRole("navigation", { name: "Estabelecimentos por cidade" });
    expect(within(nav).getByRole("link", { name: "Brasília, DF" })).toHaveAttribute(
      "href",
      "/buscar/df/brasilia",
    );
  });

  it("sem página a mostrar, ou com estado escolhido, o bloco não aparece", () => {
    montar();
    expect(screen.queryByRole("heading", { name: "Estabelecimentos por cidade" })).toBeNull();
    cleanup();
    montar({
      motivo: "estado",
      busca: { ...SEM_FILTRO, uf: "DF" },
      escolha: { ...ESCOLHA, paginas: PAGINAS },
    });
    expect(screen.queryByRole("heading", { name: "Estabelecimentos por cidade" })).toBeNull();
  });
});

describe("ramo escolhido", () => {
  it("o nome continua legível: fica só a cor clara sobre o fundo escuro", () => {
    montar();
    const ramo = within(screen.getByRole("region", { name: "O que você procura?" })).getAllByRole(
      "button",
    )[0]!;
    fireEvent.click(ramo);
    expect(ramo.getAttribute("aria-pressed")).toBe("true");
    const classes = ramo.className.split(" ");
    expect(classes).toContain("text-background");
    expect(classes).toContain("bg-foreground");
    expect(classes).not.toContain("text-foreground");
    expect(classes).not.toContain("bg-background");
  });
});
