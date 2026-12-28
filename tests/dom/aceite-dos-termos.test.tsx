import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 3477: o aceite é pedido uma vez, com a caixa desmarcada, e nada trava para quem não aceita. */
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  caminho: "/app",
  termos: null as unknown,
  leitura: vi.fn(),
  dados: { termos: null as unknown, falhou: false },
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useLoaderData: () => m.dados }),
  useRouter: () => ({ invalidate: vi.fn(async () => {}) }),
  useRouterState: ({ select }: { select: (s: object) => unknown }) =>
    select({ location: { pathname: m.caminho } }),
  Link: ({ children, search }: { children: ReactNode; search?: { versao?: number } }) => (
    <a href={`/termos${search?.versao ? `?versao=${search.versao}` : ""}`}>{children}</a>
  ),
}));
vi.mock("@/components/public/public-layout", () => ({
  PublicLayout: ({ children, title, subtitle }: Record<string, ReactNode>) => (
    <main>
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {children}
    </main>
  ),
}));
vi.mock("@/lib/conteudo/termos", async (original) => ({
  ...(await original<typeof import("@/lib/conteudo/termos")>()),
  lerTermos: m.leitura,
}));
// a lista de quem falta tem o próprio teste: prazo-dos-termos.test.tsx
vi.mock("@/components/plataforma/termos/quem-falta-aceitar", () => ({
  QuemFaltaAceitar: () => null,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

import { AceiteDosTermos } from "@/components/conta/aceite-dos-termos";
import { Route as Pagina } from "@/routes/termos";
import { Route as Plataforma } from "@/routes/_authenticated/platform.termos";

const pendente = {
  versao: 1,
  resumo: "Primeira versão dos termos de uso.",
  ja_aceitou: false,
  falta_eu: true,
  faltam_lojas: [] as { id: string; nome: string; fuso: string; venda_para_em: string | null }[],
};
const LOJAS = [
  { id: "l1", nome: "Salão Lua", fuso: "America/Sao_Paulo", venda_para_em: null },
  { id: "l2", nome: "Barbearia Sol", fuso: "America/Sao_Paulo", venda_para_em: null },
];
const aceites = () =>
  m.rpc.mock.calls.filter(([nome]) => nome === "brizu_aceitar_termos").map(([, args]) => args);
const caixa = () => screen.findByRole("checkbox", { name: /Li e aceito/ });
const botao = () => screen.getByRole("button", { name: "Aceitar os termos" }) as HTMLButtonElement;
const tela = (lojas: string | null = "") => <AceiteDosTermos userId="u1" lojas={lojas} />;

beforeEach(() => {
  vi.clearAllMocks();
  m.caminho = "/app";
  m.termos = pendente;
  m.rpc.mockImplementation(async (nome: string) =>
    nome === "brizu_meus_termos"
      ? { data: m.termos, error: null }
      : { data: nome === "brizu_publicar_termos" ? 2 : null, error: null },
  );
});
afterEach(cleanup);

describe("pedido de aceite", () => {
  it("caixa desmarcada; só com ela marcada o aceite vai, com a versão lida", async () => {
    render(tela());
    expect((await caixa()).getAttribute("aria-checked")).toBe("false");
    expect(botao().disabled).toBe(true);
    expect(screen.getByRole("link", { name: /Ler os Termos de Uso/ }).getAttribute("href")).toBe(
      "/termos?versao=1",
    );
    fireEvent.click(await caixa());
    fireEvent.click(botao());
    await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
    expect(aceites()).toEqual([{ _versao: 1, _tela: "primeira_entrada" }]);
  });

  it("a dona aceita por ela e pelos estabelecimentos, com o nome deles na frase", async () => {
    m.termos = { ...pendente, faltam_lojas: LOJAS };
    render(tela("l1,l2"));
    expect(
      await screen.findByRole("checkbox", {
        name: "Li e aceito os Termos de Uso, por mim e em nome de Salão Lua e Barbearia Sol",
      }),
    ).toBeTruthy();
    fireEvent.click(await caixa());
    fireEvent.click(botao());
    await waitFor(() => expect(aceites()).toHaveLength(2));
    expect(aceites()).toEqual([
      { _versao: 1, _tela: "primeira_entrada", _shop_id: "l1" },
      { _versao: 1, _tela: "primeira_entrada", _shop_id: "l2" },
    ]);
  });

  it("versão nova: diz o que mudou; estabelecimento novo: só o nome dele", async () => {
    m.termos = { ...pendente, versao: 2, ja_aceitou: true, resumo: "Mudou o item 3." };
    const { unmount } = render(tela());
    expect(await screen.findByText("Os Termos de Uso mudaram")).toBeTruthy();
    expect(screen.getByText("Mudou o item 3.")).toBeTruthy();
    fireEvent.click(await caixa());
    fireEvent.click(botao());
    await waitFor(() => expect(aceites()).toEqual([{ _versao: 2, _tela: "versao_nova" }]));
    unmount();
    m.rpc.mockClear();
    m.termos = { ...pendente, ja_aceitou: true, falta_eu: false, faltam_lojas: [LOJAS[0]!] };
    render(tela("l1"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Li e aceito os Termos de Uso em nome de Salão Lua",
      }),
    );
    fireEvent.click(botao());
    await waitFor(() =>
      expect(aceites()).toEqual([{ _versao: 1, _tela: "loja_nova", _shop_id: "l1" }]),
    );
  });

  it("não aparece para quem não deve nada, na criação do estabelecimento, nem se a leitura falha", async () => {
    m.termos = { ...pendente, falta_eu: false };
    const { unmount } = render(tela());
    await waitFor(() => expect(m.rpc).toHaveBeenCalled());
    expect(screen.queryByRole("checkbox")).toBeNull();
    unmount();
    m.termos = pendente;
    m.caminho = "/comecar";
    const criando = render(tela());
    await waitFor(() => expect(m.rpc).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("checkbox")).toBeNull();
    criando.unmount();
    m.caminho = "/app";
    m.rpc.mockResolvedValue({ data: null, error: { message: "fora" } });
    render(tela());
    await waitFor(() => expect(m.rpc).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("reler a lista de estabelecimentos não desmarca; ganhar um pergunta de novo", async () => {
    const { rerender } = render(tela(null));
    expect(m.rpc).not.toHaveBeenCalled();
    rerender(tela(""));
    fireEvent.click(await caixa());
    rerender(tela(null));
    rerender(tela(""));
    expect((await caixa()).getAttribute("aria-checked")).toBe("true");
    expect(m.rpc).toHaveBeenCalledTimes(1);
    m.termos = { ...pendente, faltam_lojas: [LOJAS[0]!] };
    rerender(tela("l1"));
    expect(await screen.findByRole("checkbox", { name: /Salão Lua/ })).toBeTruthy();
  });

  it("diz quando a venda online para, só do estabelecimento que vende, e quando já parou", async () => {
    m.termos = {
      ...pendente,
      faltam_lojas: [{ ...LOJAS[0]!, venda_para_em: "2099-01-10T12:00:00Z" }, LOJAS[1]!],
    };
    const { unmount } = render(tela("l1,l2"));
    expect(
      await screen.findByText("Sem o aceite, a venda online de Salão Lua para em 10/01/2099."),
    ).toBeTruthy();
    expect(screen.queryByText(/venda online de Barbearia Sol/)).toBeNull();
    unmount();
    m.termos = {
      ...pendente,
      faltam_lojas: [{ ...LOJAS[0]!, venda_para_em: "2026-01-10T12:00:00Z" }],
    };
    render(tela("l1"));
    expect(
      await screen.findByText(/Salão Lua parou em 10\/01\/2026\. Ela volta na hora do aceite/),
    ).toBeTruthy();
  });

  it("a versão mudou enquanto lia: avisa, desmarca e mostra a nova", async () => {
    render(tela());
    fireEvent.click(await caixa());
    m.rpc.mockImplementation(async (nome: string) =>
      nome === "brizu_meus_termos"
        ? { data: { ...pendente, versao: 2 }, error: null }
        : { data: null, error: { message: "termos: versão antiga" } },
    );
    fireEvent.click(botao());
    expect((await screen.findByRole("alert")).textContent).toContain("Os termos mudaram agora");
    expect((await caixa()).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("link", { name: /Ler os Termos/ }).getAttribute("href")).toBe(
      "/termos?versao=2",
    );
  });
});

const VERSOES = [
  { numero: 2, vale_desde: "2099-01-01T03:00:00Z", resumo: "Mudou o item 3." },
  { numero: 1, vale_desde: "2026-06-21T03:00:00Z", resumo: "Primeira versão." },
];
const TEXTO = "## 1. Aceitação\n\n" + "Texto aprovado dos termos. ".repeat(10);
const lidos = (numero: number) => ({
  versoes: VERSOES,
  emVigor: 1,
  versao: VERSOES.find((v) => v.numero === numero)!,
  texto: TEXTO,
});

describe("página /termos", () => {
  const Tela = (Pagina as unknown as { options: { component: ComponentType } }).options.component;
  const opcoes = (
    Pagina as unknown as {
      options: {
        validateSearch: (b: object) => object;
        loader: (a: object) => Promise<{ termos: unknown; falhou: boolean }>;
      };
    }
  ).options;

  it("mostra a versão em vigor e o caminho para as outras", () => {
    m.dados = { termos: lidos(1), falhou: false };
    render(<Tela />);
    expect(screen.getByText("Versão 1, em vigor desde 21/06/2026.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "1. Aceitação" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Versão 2/ }).getAttribute("href")).toBe(
      "/termos?versao=2",
    );
  });

  it("a que ainda não vale diz isso e leva à que vale", () => {
    m.dados = { termos: lidos(2), falhou: false };
    render(<Tela />);
    expect(screen.getByText(/já publicada. Passa a valer em 01\/01\/2099/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Ler a versão 1/ }).getAttribute("href")).toBe(
      "/termos",
    );
  });

  it("leitura que falha não mostra texto nenhum: diz e oferece tentar", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.leitura.mockRejectedValue(new Error("fora"));
    m.dados = (await opcoes.loader({ deps: {} })) as typeof m.dados;
    render(<Tela />);
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar");
    expect(screen.getByRole("heading", { name: "Termos de Uso" })).toBeTruthy();
  });

  it("versão que não existe, e endereço com lixo", () => {
    m.dados = { termos: null, falhou: false };
    render(<Tela />);
    expect(screen.getByText(/não existe/)).toBeTruthy();
    expect(opcoes.validateSearch({ versao: "2" })).toEqual({ versao: 2 });
    for (const lixo of ["-1", "1.5", "x", "", undefined, "1e9"])
      expect(opcoes.validateSearch({ versao: lixo })).toEqual({});
  });
});

describe("publicar, na plataforma", () => {
  const Tela = (Plataforma as unknown as { options: { component: ComponentType } }).options
    .component;
  const publicar = () => screen.getByRole("button", { name: "Publicar" }) as HTMLButtonElement;
  const escrever = (campo: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(campo), { target: { value } });

  it("só publica com data, resumo e texto diferente, depois de confirmar", async () => {
    m.leitura.mockResolvedValue({ ...lidos(1), versoes: [VERSOES[1]] });
    render(<Tela />);
    expect(await screen.findByRole("heading", { name: "Publicar a versão 2" })).toBeTruthy();
    expect(publicar().disabled).toBe(true);
    escrever(/Passa a valer/, "2099-01-10T09:00");
    escrever(/O que mudou/, "Entrou a cláusula da contestação.");
    expect(screen.getByText(/ainda é igual/)).toBeTruthy();
    escrever(/Texto inteiro/, `${TEXTO}\n\n## 9. Contestação`);
    // a cláusula do dinheiro obriga a pedir o aceite
    const exige = screen.getByRole("checkbox", { name: /Pedir o aceite/ }) as HTMLButtonElement;
    fireEvent.click(exige);
    fireEvent.click(screen.getByRole("checkbox", { name: /cláusula da contestação/ }));
    expect(exige.getAttribute("aria-checked")).toBe("true");
    expect(exige.disabled).toBe(true);
    fireEvent.click(publicar());
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("10/01/2099 às 09:00");
    expect(m.rpc).not.toHaveBeenCalled();
    fireEvent.click(
      [...dialogo.querySelectorAll("button")].find((b) => b.textContent === "Publicar")!,
    );
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith("brizu_publicar_termos", {
        _vale_desde: "2099-01-10T12:00:00.000Z",
        _resumo: "Entrou a cláusula da contestação.",
        _texto: `${TEXTO}\n\n## 9. Contestação`,
        _exige_novo_aceite: true,
        _clausula_contestacao: true,
      }),
    );
  });

  it("data no passado: não chama o banco e diz por quê", async () => {
    m.leitura.mockResolvedValue({ ...lidos(1), versoes: [VERSOES[1]] });
    render(<Tela />);
    await screen.findByRole("heading", { name: "Publicar a versão 2" });
    escrever(/Passa a valer/, "2020-01-10T09:00");
    escrever(/O que mudou/, "Correção do item 3.");
    escrever(/Texto inteiro/, `${TEXTO} Mudou.`);
    fireEvent.click(publicar());
    const dialogo = await screen.findByRole("alertdialog");
    fireEvent.click(
      [...dialogo.querySelectorAll("button")].find((b) => b.textContent === "Publicar")!,
    );
    expect(await screen.findByText(/só pode valer a partir de agora/)).toBeTruthy();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("com uma versão futura publicada, a próxima parte dela", async () => {
    m.leitura.mockImplementation(async (n?: number) => lidos(n ?? 1));
    render(<Tela />);
    expect(await screen.findByRole("heading", { name: "Publicar a versão 3" })).toBeTruthy();
    expect(screen.getByText("Em vigor")).toBeTruthy();
    expect(screen.getByText("Ainda não vale")).toBeTruthy();
  });
});
