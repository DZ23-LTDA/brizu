// R40, fatia 2, e R032: a aba "Possíveis duplicadas", o aviso na lista e o selo
// "Telefone inválido" de Clientes. A equipe (gestão e recepção) vê a aba e o
// aviso; só a gestão corrige; o profissional não vê nada; nada junta fichas.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gerencia: true,
  equipe: true,
  grupos: [] as unknown[],
  gruposErro: false as false | true | { code: string; message: string },
  chamadas: [] as { nome: string; args: unknown }[],
  rpcCorrigir: vi.fn(),
  lerPagina: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({ options: opcoes }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: "loja-a", timezone: "America/Manaus" }, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ contexts: [] }) }));
vi.mock("@/lib/loja/gerencia-da-loja", () => ({
  gerenciaALoja: () => mocks.gerencia,
  equipeDaLoja: () => mocks.equipe,
  donaDaLoja: () => false,
}));
vi.mock("@/components/admin/new-client-dialog", () => ({ NewClientDialog: () => null }));
vi.mock("@/components/admin/client-groups-dialog", () => ({ ClientGroupsDialog: () => null }));
vi.mock("@/components/admin/clientes-que-sumiram", () => ({ ClientesQueSumiram: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/clientes/clientes-da-loja", async (original) => ({
  ...(await original<typeof import("@/lib/clientes/clientes-da-loja")>()),
  lerPaginaDeClientes: mocks.lerPagina,
  contarClientes: vi.fn().mockResolvedValue(2),
  fidelidadeEmUso: vi.fn().mockResolvedValue(true),
  contarPorSegmento: vi
    .fn()
    .mockResolvedValue({ vip: 0, frequente: 0, novo: 0, em_risco: 0, dormente: 0, ativo: 0 }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      mocks.chamadas.push({ nome, args });
      if (nome === "brizu_conciliacao_da_loja") {
        return Promise.resolve(
          mocks.gruposErro
            ? {
                data: null,
                error: mocks.gruposErro === true ? { message: "negado" } : mocks.gruposErro,
              }
            : { data: mocks.grupos, error: null },
        );
      }
      return mocks.rpcCorrigir(nome, args);
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/clientes");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const ficha = (
  id: string,
  nome: string,
  telefone: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  nome,
  telefone,
  marcada: false,
  titular: false,
  arquivada: false,
  atendimentos: 2,
  ultima_visita: "2026-12-01T13:00:00Z",
  ...extra,
});
const grupo = (id: string, fichas: unknown[], motivo = "duplicada") => ({
  grupo: id,
  motivo,
  criado_em: "2026-12-10T10:00:00Z",
  fichas,
});
const par = () =>
  grupo("g1", [
    ficha("a", "Ana Titular", "11987654321", { titular: true }),
    ficha("b", "Ana Irmã", "11987654321", { marcada: true, atendimentos: 1 }),
  ]);
const linhaDaLista = (id: string, name: string, phone: string) => ({
  id,
  name,
  phone,
  email: null,
  loyalty_points: 0,
  cashback_balance: 0,
  total_no_shows: 0,
  created_at: "2026-01-01T00:00:00Z",
});

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Pagina />
    </QueryClientProvider>,
  );
}
const abrirAba = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /Possíveis duplicadas/ }));
};

beforeEach(() => {
  mocks.gerencia = true;
  mocks.equipe = true;
  mocks.gruposErro = false;
  mocks.chamadas = [];
  mocks.grupos = [par()];
  mocks.rpcCorrigir.mockReset().mockResolvedValue({ data: null, error: null });
  mocks.lerPagina.mockReset().mockResolvedValue({
    fichas: [linhaDaLista("x", "Sem Dígito", "123"), linhaDaLista("y", "Normal", "11987654321")],
    indicadores: [],
    proximo: null,
  });
});
afterEach(cleanup);

describe("aba Possíveis duplicadas", () => {
  it("o profissional não vê a aba, o aviso nem a ação, e nem pede os grupos", async () => {
    mocks.gerencia = false;
    mocks.equipe = false;
    montar();
    expect((await screen.findAllByText("Telefone inválido")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("group", { name: "Visão da lista" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Possíveis duplicadas/ })).toBeNull();
    expect(screen.queryByTestId("aviso-duplicadas")).toBeNull();
    expect(screen.queryByRole("button", { name: /Corrigir telefone/ })).toBeNull();
    expect(mocks.chamadas.some((c) => c.nome === "brizu_conciliacao_da_loja")).toBe(false);
  });

  it("a recepção vê o aviso e a aba (sem Sumiram), lê os grupos e não tem o botão de corrigir", async () => {
    mocks.gerencia = false;
    montar();
    const aviso = await screen.findByTestId("aviso-duplicadas");
    expect(aviso.getAttribute("role")).toBe("status");
    expect(aviso.textContent).toContain("1 grupo de possíveis fichas duplicadas para conferir.");
    expect(screen.queryByRole("button", { name: "Sumiram" })).toBeNull();
    fireEvent.click(within(aviso).getByRole("button", { name: "Ver possíveis duplicadas" }));
    const cartao = await screen.findByTestId("grupo-duplicado");
    expect(within(cartao).getByText("Ana Titular")).toBeTruthy();
    expect(within(cartao).getAllByText("(11) 98765-4321")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Corrigir telefone/ })).toBeNull();
    expect(
      screen.getByText(/Peça à gestão do estabelecimento para corrigir o telefone/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Possíveis duplicadas (1)" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("a gestão vê o aviso no plural e o botão leva à aba", async () => {
    mocks.grupos = [par(), grupo("g2", [ficha("c", "Carla", "123")], "invalido")];
    montar();
    const aviso = await screen.findByTestId("aviso-duplicadas");
    expect(aviso.textContent).toContain("2 grupos de possíveis fichas duplicadas para conferir.");
    expect(screen.getByRole("button", { name: "Sumiram" })).toBeTruthy();
    fireEvent.click(within(aviso).getByRole("button", { name: "Ver possíveis duplicadas" }));
    expect(await screen.findAllByTestId("grupo-duplicado")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /Corrigir telefone de/ }).length).toBeGreaterThan(
      0,
    );
  });

  it("sem grupos, nenhum aviso na lista", async () => {
    mocks.grupos = [];
    montar();
    expect((await screen.findAllByText("Normal")).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(mocks.chamadas.some((c) => c.nome === "brizu_conciliacao_da_loja")).toBe(true),
    );
    expect(screen.queryByTestId("aviso-duplicadas")).toBeNull();
  });

  it("ficha anonimizada (sem telefone) não ganha o selo de inválido", async () => {
    mocks.lerPagina.mockResolvedValue({
      fichas: [linhaDaLista("z", "Cliente removido", "")],
      indicadores: [],
      proximo: null,
    });
    montar();
    expect((await screen.findAllByText("Cliente removido")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Telefone inválido")).toBeNull();
  });

  it("a gestão vê a contagem, os dois lados, o telefone inteiro e quem é a titular", async () => {
    montar();
    expect(await screen.findByRole("button", { name: "Possíveis duplicadas (1)" })).toBeTruthy();
    await abrirAba();
    const cartao = await screen.findByTestId("grupo-duplicado");
    expect(within(cartao).getAllByText("(11) 98765-4321")).toHaveLength(2);
    expect(within(cartao).getByText("Titular")).toBeTruthy();
    expect(within(cartao).getByText("Sem número próprio")).toBeTruthy();
    expect(within(cartao).getByText(/1 atendimento\b/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /juntar/i })).toBeNull();
    expect(mocks.chamadas).toContainEqual({
      nome: "brizu_conciliacao_da_loja",
      args: { _loja: "loja-a" },
    });
  });

  it("mostra a ficha arquivada e a de telefone fora do padrão, que vem sozinha no grupo", async () => {
    mocks.grupos = [
      grupo("g2", [ficha("c", "Carla", "123", { arquivada: true })], "invalido"),
      grupo("g3", [ficha("d", "Uma só", "11987654321")], "duplicada"),
    ];
    montar();
    await abrirAba();
    const cartao = await screen.findByTestId("grupo-duplicado");
    expect(within(cartao).getByText("Telefone fora do padrão")).toBeTruthy();
    expect(within(cartao).getByText("Arquivada")).toBeTruthy();
    // grupo "duplicada" com uma ficha só não aparece: o banco o fecha
    expect(screen.getAllByTestId("grupo-duplicado")).toHaveLength(1);
  });

  it("sem grupos: 'Nenhuma ficha para conferir'", async () => {
    mocks.grupos = [];
    montar();
    await abrirAba();
    expect(await screen.findByText("Nenhuma ficha para conferir.")).toBeTruthy();
  });

  it("erro de leitura: avisa e deixa tentar de novo", async () => {
    mocks.gruposErro = true;
    montar();
    await abrirAba();
    expect(
      await screen.findByText("Não foi possível carregar as possíveis duplicadas."),
    ).toBeTruthy();
    mocks.gruposErro = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByTestId("grupo-duplicado")).toBeTruthy();
  });

  it("impasse na leitura da lista: frase própria e tentar de novo", async () => {
    mocks.gruposErro = { code: "40P01", message: "deadlock detected" };
    montar();
    await abrirAba();
    expect(
      await screen.findByText("Outra pessoa mexeu nesse grupo agora. Tente de novo."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/deadlock/i);
    mocks.gruposErro = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByTestId("grupo-duplicado")).toBeTruthy();
  });

  it("motivo desconhecido e linha vazia são ignorados, sem título em branco", async () => {
    mocks.grupos = [
      null,
      grupo(
        "g9",
        [ficha("a", "Ana", "11987654321"), ficha("b", "Bia", "11987650000")],
        "novo_motivo",
      ),
      par(),
    ];
    montar();
    await abrirAba();
    expect(await screen.findAllByTestId("grupo-duplicado")).toHaveLength(1);
    expect(screen.getByText("Fichas com o mesmo telefone")).toBeTruthy();
  });

  it("dado fora do formato não derruba a tela", async () => {
    mocks.grupos = [
      grupo("g1", [
        ficha("a", "Ana", "11987654321"),
        null,
        "x",
        { id: 5 },
        ficha("b", "Bia", "11987650000"),
      ]),
    ];
    montar();
    await abrirAba();
    expect(
      within(await screen.findByTestId("grupo-duplicado")).getAllByRole("listitem"),
    ).toHaveLength(2);
  });
});

describe("Corrigir telefone", () => {
  const abrir = async () => {
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /Corrigir telefone de Sem Dígito/ }))[0]!,
    );
    return screen.findByLabelText("Telefone certo");
  };

  it("o selo da lista abre o diálogo; número fora do padrão é recusado sem ir ao banco", async () => {
    montar();
    const campo = await abrir();
    fireEvent.change(campo, { target: { value: "999" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar telefone" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Use um telefone do Brasil com DDD.",
    );
    expect(mocks.rpcCorrigir).not.toHaveBeenCalled();
  });

  it("número de fora do Brasil não vira um número brasileiro", async () => {
    montar();
    fireEvent.change(await abrir(), { target: { value: "+7 999 123 4567" } });
    expect((screen.getByLabelText("Telefone certo") as HTMLInputElement).value).toBe(
      "+7 999 123 4567",
    );
    fireEvent.click(screen.getByRole("button", { name: "Salvar telefone" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Use um telefone do Brasil com DDD.",
    );
    expect(mocks.rpcCorrigir).not.toHaveBeenCalled();
  });

  it("número certo: manda à função do banco e fecha", async () => {
    montar();
    fireEvent.change(await abrir(), { target: { value: "11 97000-1111" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar telefone" }));
    await waitFor(() =>
      expect(mocks.rpcCorrigir).toHaveBeenCalledWith("brizu_ficha_corrigir_telefone", {
        _ficha: "x",
        _telefone: "11 97000-1111",
      }),
    );
    await waitFor(() => expect(screen.queryByLabelText("Telefone certo")).toBeNull());
  });

  it.each([
    ["telefone_ja_cadastrado", "Esse número já é de outra ficha deste estabelecimento."],
    ["telefone_invalido", "Use um telefone do Brasil com DDD."],
    [
      "loja_somente_leitura",
      "Este estabelecimento está em modo leitura: o plano precisa estar em dia para alterar fichas.",
    ],
    ["sem_permissao", "Só quem gerencia o estabelecimento pode corrigir o telefone de uma ficha."],
    [
      "telefone_de_ficha_com_conta_exige_codigo",
      "Este cliente tem conta no app: ele mesmo troca o telefone, no perfil, com um código.",
    ],
  ])("o erro %s tem mensagem própria e o diálogo continua aberto", async (codigo, texto) => {
    mocks.rpcCorrigir.mockResolvedValue({ data: null, error: { message: codigo, code: "23505" } });
    montar();
    fireEvent.change(await abrir(), { target: { value: "11 97000-1111" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar telefone" }));
    expect((await screen.findByRole("alert")).textContent).toBe(texto);
    expect(screen.getByLabelText("Telefone certo")).toBeTruthy();
  });

  it.each([
    ["impasse detectado (40P01)", { code: "40P01", message: "deadlock detected" }],
    ["40P01 só pelo código (o detector da agenda)", { code: "40P01", message: "falha" }],
    ["40001 só pelo código", { code: "40001", message: "falha" }],
    ["falha de serialização (40001)", { code: "40001", message: "could not serialize access" }],
    ["impasse sem código, só o texto", { message: "deadlock detected" }],
    ["serialização sem código, só o texto", { message: "could not serialize access" }],
  ])("%s: frase própria, nunca a mensagem crua, e a lista é lida de novo", async (_nome, erro) => {
    mocks.rpcCorrigir.mockResolvedValue({ data: null, error: erro });
    montar();
    fireEvent.change(await abrir(), { target: { value: "11 97000-1111" } });
    const leiturasAntes = mocks.chamadas.filter(
      (c) => c.nome === "brizu_conciliacao_da_loja",
    ).length;
    fireEvent.click(screen.getByRole("button", { name: "Salvar telefone" }));
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toBe("Outra pessoa mexeu nesse grupo agora. Tente de novo.");
    expect(document.body.textContent).not.toMatch(/deadlock|serialize/i);
    // a lista recarrega: o grupo pode ter mudado de forma
    await waitFor(() =>
      expect(
        mocks.chamadas.filter((c) => c.nome === "brizu_conciliacao_da_loja").length,
      ).toBeGreaterThan(leiturasAntes),
    );
  });

  it("erro de outro código que só cita o texto do impasse NÃO vira a frase de conflito", async () => {
    const { ehConflitoDeGravacao } = await import("@/lib/clientes/conciliacao-de-telefones");
    expect(ehConflitoDeGravacao({ code: "23505", message: "deadlock detected" })).toBe(false);
    expect(ehConflitoDeGravacao({ code: "22023", message: "could not serialize access" })).toBe(
      false,
    );
    expect(ehConflitoDeGravacao(null)).toBe(false);
    expect(ehConflitoDeGravacao("deadlock detected")).toBe(false);
  });

  it("a leitura dos grupos é POST (a função grava ao listar): sem get nem head no RPC", async () => {
    const { readFileSync } = await import("node:fs");
    const fonte = readFileSync("src/lib/clientes/conciliacao-de-telefones.ts", "utf8");
    const chamada = fonte.slice(fonte.indexOf('rpc("brizu_conciliacao_da_loja"'));
    expect(chamada.split(";")[0]).not.toMatch(/\b(get|head)\s*:/);
    // e nada guarda o resultado como se fosse leitura barata: a tela sempre pergunta ao abrir
    expect(fonte).not.toMatch(/staleTime/);
    // o impasse usa o detector que a agenda já usa (src/lib/agenda-acoes.ts)
    expect(fonte).toMatch(/import \{ erroDeImpasse \} from "@\/lib\/agenda-acoes"/);
  });

  it("a última visita é o dia da loja: 23:30 de 30/11 em Manaus", async () => {
    // em Brasília já seria 01/12
    mocks.grupos = [
      grupo("g1", [
        ficha("a", "Ana Titular", "11987654321", {
          titular: true,
          ultima_visita: "2026-12-01T03:30:00Z",
        }),
        ficha("b", "Ana Irmã", "11987654321", { ultima_visita: null }),
      ]),
    ];
    montar();
    await abrirAba();
    expect(await screen.findByText(/última visita: 30\/11\/2026/)).toBeTruthy();
  });
});
