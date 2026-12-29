import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Item 1.139: a ficha do suporte e o que a pessoa responsável vê. A regra está no banco e em tests/unit/ficha-do-suporte.test.ts. */
const LOJA = "00000000-0000-4000-8000-000000003401";
const m = vi.hoisted(() => ({
  ler: vi.fn(),
  abrir: vi.fn(),
  listar: vi.fn(),
  mensalidades: vi.fn(),
  busca: { loja: undefined as string | undefined },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({
    options: opcoes,
    useSearch: () => m.busca,
  }),
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
vi.mock("@/lib/plataforma/devolucao-do-plano.functions", () => ({
  mensalidadesDaLoja: m.mensalidades,
}));
vi.mock("@/lib/plataforma/ficha-do-suporte.functions", () => ({
  ABERTURA_FALHOU: "Não foi possível registrar a abertura.",
  FICHA_FALHOU: "Não foi possível ler a ficha agora.",
  ABERTURAS_FALHARAM: "Não foi possível ver quando a ficha foi aberta agora.",
  lerFicha: m.ler,
  abrirFicha: m.abrir,
  fichasDaMinhaConta: m.listar,
}));

import { FichasAbertasPeloSuporte } from "@/components/conta/fichas-abertas-pelo-suporte";

const { Route } =
  (await import("@/routes/_authenticated/platform.ficha-do-estabelecimento")) as unknown as {
    Route: { options: { component: () => ReactNode } };
  };
const Pagina = Route.options.component;

function mostrar(tela: ReactNode) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {tela}
    </QueryClientProvider>,
  );
}

const FICHA = {
  segundos_restantes: 1800,
  estabelecimento: {
    nome: "Studio Aurora",
    criado_em: "2026-10-01T12:00:00Z",
    suspenso_em: null,
    oculto_em: null,
    motivo_da_suspensao: null,
    motivo_da_ocultacao: null,
  },
  envios: {
    whatsapp: { situacao: "connected", em: "2026-12-24T12:00:00Z" },
    falhas: [{ canal: "whatsapp", tipo: "mensagem", quantas: 4, ultima: "2026-12-25T12:00:00Z" }],
  },
  lgpd: { abertos: 0, prazo: null },
  falhou: ["cobranca", "uso", "atividade"],
};

const MENSALIDADES = {
  faturas: [
    {
      id: "in_1",
      pagaEm: "2026-12-05T12:00:00Z",
      pagoCentavos: 9900,
      devolvidoCentavos: 900,
      meio: null,
    },
  ],
  pixDaWoovi: [],
  devolucoes: [],
  horariosFuturos: 0,
  incompleta: false,
};
const botaoDeAbrir = () =>
  screen.findByRole<HTMLButtonElement>("button", { name: "Abrir a ficha" });
/** Título nível 1 da tela; falha se não houver exatamente um. */
const tituloDaTela = () => screen.getByRole("heading", { level: 1 }).textContent;

beforeEach(() => {
  for (const f of [m.ler, m.abrir, m.listar, m.mensalidades]) f.mockReset();
  m.mensalidades.mockResolvedValue(MENSALIDADES);
  m.busca.loja = LOJA;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Plataforma: a ficha do estabelecimento", () => {
  it("pede o motivo, avisa quem vai ver, e só então lê as mensalidades e mostra os dados", async () => {
    m.ler.mockResolvedValueOnce(null).mockResolvedValue(FICHA);
    m.abrir.mockResolvedValue({ valeAte: "2026-12-26T15:30:00Z" });
    mostrar(<Pagina />);

    const botao = await botaoDeAbrir();
    expect(botao.disabled).toBe(true);
    expect(tituloDaTela()).toBe("Abrir a ficha deste estabelecimento");
    expect(screen.getByText(/quem é responsável pelo estabelecimento vê a data/)).toBeTruthy();
    expect(screen.getByText(/não mostra clientes, conversas, fichas de saúde/)).toBeTruthy();
    expect(screen.queryByText(/O tempo desta ficha acabou/)).toBeNull();
    expect(m.mensalidades).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Falha de envio" }));
    fireEvent.click(botao);

    expect(await screen.findByRole("heading", { name: "Studio Aurora" })).toBeTruthy();
    expect(tituloDaTela()).toBe("Studio Aurora");
    expect(m.abrir).toHaveBeenCalledWith({ data: { shopId: LOJA, motivo: "falha_de_envio" } });
    expect(screen.getByText("4, a última em 25/12/2026")).toBeTruthy();
    expect(screen.getByText("Conectado em 24/12/2026")).toBeTruthy();
    expect((await screen.findByText(/99,00/)).textContent).toMatch(/devolvido: .*9,00/);
    // bloco que não veio diz que falhou, nunca zero nem vazio
    expect(screen.getAllByText("Não deu para carregar agora.")).toHaveLength(4);
  });

  it("sem registro, continua no pedido de motivo e diz o que houve", async () => {
    m.ler.mockResolvedValue(null);
    m.abrir.mockRejectedValue(new Error("Não foi possível registrar a abertura."));
    mostrar(<Pagina />);
    fireEvent.click(await screen.findByRole("radio", { name: "Outro" }));
    fireEvent.click(await botaoDeAbrir());
    expect((await screen.findByRole("alert")).textContent).toContain("registrar a abertura");
    expect(m.ler).toHaveBeenCalledTimes(1);
  });

  it("ATAQUE: no fim do prazo os dados somem na hora, mesmo sem rede, e a tela diz por quê", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    m.ler
      .mockResolvedValueOnce({ ...FICHA, segundos_restantes: 60 })
      .mockReturnValue(new Promise(() => {}));
    mostrar(<Pagina />);
    expect(await screen.findByRole("heading", { name: "Studio Aurora" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(screen.queryByText("Studio Aurora")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(
      "O tempo desta ficha acabou. Abra de novo para continuar.",
    );
  });

  it("leitura que falhou é erro com nova tentativa, não pedido de motivo", async () => {
    m.ler.mockRejectedValue(new Error("Não foi possível ler a ficha agora."));
    mostrar(<Pagina />);
    // o leitor de tela acha a página pelo título também enquanto carrega e quando falha
    expect(screen.getByRole("status")).toBeTruthy();
    expect(tituloDaTela()).toBe("Ficha do estabelecimento");
    expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(tituloDaTela()).toBe("Ficha do estabelecimento");
  });

  it("mensalidade que não veio é erro só no bloco dela", async () => {
    m.ler.mockResolvedValue(FICHA);
    m.mensalidades.mockRejectedValue(new Error("x"));
    mostrar(<Pagina />);
    expect(await screen.findByText("Não foi possível ler as mensalidades.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Studio Aurora" })).toBeTruthy();
  });

  it("sem estabelecimento no endereço, diz por onde abrir", () => {
    m.busca.loja = undefined;
    mostrar(<Pagina />);
    expect(tituloDaTela()).toBe("Ficha do estabelecimento");
    expect(screen.getByRole("alert").textContent).toContain("em Empresas");
    expect(m.ler).not.toHaveBeenCalled();
  });
});

describe("a pessoa responsável, em /conta/suporte", () => {
  it("vê o estabelecimento e o motivo", async () => {
    m.listar.mockResolvedValue([
      { loja: "Studio Aurora", motivo: "Problema de cobrança", aberta_em: "2026-12-26T15:05:00Z" },
    ]);
    mostrar(<FichasAbertasPeloSuporte />);
    expect((await screen.findByRole("listitem")).textContent).toMatch(
      /Studio Aurora.*26\/12\/2026.*Motivo: Problema de cobrança/,
    );
  });

  it("sem abertura não ocupa a tela; falha é erro, não ausência", async () => {
    m.listar.mockResolvedValueOnce([]);
    mostrar(<FichasAbertasPeloSuporte />);
    await waitFor(() => expect(m.listar).toHaveBeenCalled());
    expect(screen.queryByRole("heading")).toBeNull();
    cleanup();
    m.listar.mockRejectedValue(new Error("Não foi possível ver quando a ficha foi aberta agora."));
    mostrar(<FichasAbertasPeloSuporte />);
    expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });
});
