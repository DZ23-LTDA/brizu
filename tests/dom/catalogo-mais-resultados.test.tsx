// R58 F0.3: "Mostrar mais resultados" na lista de /sou-cliente e a volta da loja para a lista.
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  buscar: vi.fn(),
  consultar: vi.fn(),
  altura: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useElementScrollRestoration: mocks.altura,
}));
vi.mock("@/lib/loja/catalogo-perto.functions", () => ({
  RAIOS_KM: [5, 10, 25, 50],
  buscarCatalogoPerto: mocks.buscar,
}));
vi.mock("@/lib/loja/tem-horario.functions", () => ({ consultarTemHorario: mocks.consultar }));

import { BarberCatalog } from "@/components/catalog/barber-catalog";
import { useMaisResultados } from "@/components/catalog/use-mais-resultados";
import { useVoltaParaALista } from "@/components/catalog/use-volta-para-a-lista";
import { resumoDoPedido } from "@/lib/booking-idempotency";
import { hojeDaPlataforma } from "@/lib/loja/tem-horario-pagina";

const ID = (n: number) => `${String(n).padStart(8, "0")}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
const loja = (n: number) => ({
  profile_id: `p${n}`,
  shop_id: ID(n),
  slug: `loja-${n}`,
  name: `Loja ${n}`,
  claim_state: "CLAIMED",
  booking_enabled: true,
  published: true,
  image_url: null,
  services: [],
  ramos: [],
});
const lote = (lojas: number[], cursor: string | null, extra: object = {}) =>
  ({
    items: lojas.map(loja),
    tem_mais: cursor !== null,
    proximo_cursor: cursor,
    ...extra,
  }) as never;
const busca = {
  q: "",
  uf: "SP",
  cidade: "Campinas",
  bairro: "",
  servico: "",
  disponibilidade: "" as const,
};
const BOTAO = "Mostrar mais resultados";
const FIM = "Você viu todos os estabelecimentos desta busca.";
const FALHA = "Não deu para carregar mais. Tente de novo.";
const nomes = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const clicar = () => fireEvent.click(screen.getByRole("button", { name: BOTAO }));

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  window.sessionStorage.clear();
  window.history.replaceState({ __TSR_key: "entrada-1" }, "");
  window.scrollTo = vi.fn() as never;
});
afterEach(cleanup);

describe("mostrar mais resultados", () => {
  it("acrescenta embaixo, sem repetir loja, foca a primeira nova e avisa quantas entraram", async () => {
    const pedirMais = vi.fn().mockResolvedValue(lote([2, 3, 4], null));
    render(<BarberCatalog result={lote([1, 2], "c2")} search={busca} pedirMais={pedirMais} />);
    expect(screen.getByText("Estabelecimentos em Campinas, SP")).toBeTruthy();
    expect(screen.queryByText(/encontrado|Página/)).toBeNull();
    expect(screen.queryByText(FIM)).toBeNull();
    clicar();
    expect(await screen.findByText("Mais 2 estabelecimentos. 4 na lista.")).toBeTruthy();
    expect(pedirMais.mock.calls).toEqual([["c2"]]);
    expect(nomes()).toEqual(["Loja 1", "Loja 2", "Loja 3", "Loja 4"]);
    // o foco entra logo depois de a lista aparecer
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.perfil).toBe("p3"));
    expect(screen.queryByRole("button", { name: BOTAO })).toBeNull();
    expect(screen.getByText(FIM)).toBeTruthy();
  });

  it("enquanto carrega, o segundo toque não pede de novo e o botão segue com o foco", async () => {
    let soltar!: (v: never) => void;
    const pedirMais = vi.fn().mockReturnValue(new Promise((ok) => (soltar = ok)));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    screen.getByRole("button", { name: BOTAO }).focus();
    clicar();
    const carregando = screen.getByRole("button", { name: "Carregando…" });
    fireEvent.click(carregando);
    expect(document.activeElement).toBe(carregando);
    expect(carregando).toHaveAttribute("aria-disabled", "true");
    expect(pedirMais).toHaveBeenCalledTimes(1);
    await act(async () => soltar(lote([2], "c3")));
    expect(screen.getByText("Mais 1 estabelecimento. 2 na lista.")).toBeTruthy();
    expect(screen.getByRole("button", { name: BOTAO })).toBeTruthy();
  });

  it.each([
    ["falha da busca", "catalog_search_failed"],
    ["limite de buscas atingido", "rate_limit_exceeded"],
  ])("%s: a lista fica, e tentar de novo usa o mesmo cursor", async (_caso, codigo) => {
    const pedirMais = vi
      .fn()
      .mockResolvedValueOnce(lote([2], "c3"))
      .mockRejectedValueOnce(new Error(codigo))
      .mockResolvedValueOnce(lote([3], null));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    clicar();
    await waitFor(() => expect(nomes()).toHaveLength(2));
    clicar();
    // o texto à vista e o da região viva
    expect(await screen.findAllByText(FALHA)).toHaveLength(2);
    expect(screen.queryByText(new RegExp(codigo))).toBeNull();
    expect(nomes()).toEqual(["Loja 1", "Loja 2"]);
    clicar();
    await waitFor(() => expect(nomes()).toEqual(["Loja 1", "Loja 2", "Loja 3"]));
    expect(screen.queryByText(FALHA)).toBeNull();
    expect(pedirMais.mock.calls).toEqual([["c2"], ["c3"], ["c3"]]);
  });

  it("cursor que não vale mais: a lista recomeça sozinha, sem erro e sem mexer na busca", async () => {
    const pedirMais = vi
      .fn()
      .mockResolvedValueOnce(lote([2], "c3"))
      .mockResolvedValueOnce(lote([9, 1], "n2", { recomecou: true }));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    clicar();
    await waitFor(() => expect(nomes()).toHaveLength(2));
    clicar();
    await waitFor(() => expect(nomes()).toEqual(["Loja 9", "Loja 1"]));
    expect(screen.queryByText(FALHA)).toBeNull();
    expect(pedirMais).toHaveBeenCalledTimes(2);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByText("Estabelecimentos em Campinas, SP")).toBeTruthy();
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.perfil).toBe("p9"));
  });

  // o toque chega com a lista já desenhada e antes de o React rodar os efeitos comuns
  describe("toque no instante em que a lista muda", () => {
    type Lote = Parameters<typeof useMaisResultados<{ profile_id: string }>>[0];
    const abrir = (pedir: (cursor: string) => Promise<Lote>, inicial: Lote, tocarCom: string) =>
      renderHook(
        ({ primeiro }) => {
          const lista = useMaisResultados(primeiro, pedir);
          const { cursor, mostrarMais } = lista;
          useLayoutEffect(() => {
            if (cursor === tocarCom) void mostrarMais();
          }, [cursor, mostrarMais]);
          return lista;
        },
        { initialProps: { primeiro: inicial } },
      );
    const abertas = (lista: { lotes: { profile_id: string }[][] }) =>
      lista.lotes.flat().map((l) => l.profile_id);

    it("logo depois de um lote: pede o seguinte e não perde o que chegou", async () => {
      const pedir = vi
        .fn()
        .mockResolvedValueOnce(lote([2], "c3"))
        .mockResolvedValueOnce(lote([3], null));
      const { result } = abrir(pedir, lote([1], "c2"), "c3");
      await act(async () => void (await result.current.mostrarMais()));
      await waitFor(() => expect(abertas(result.current)).toEqual(["p1", "p2", "p3"]));
      expect(pedir.mock.calls).toEqual([["c2"], ["c3"]]);
    });

    it("logo depois de outra busca: pede o lote da nova", async () => {
      const pedir = vi.fn().mockResolvedValueOnce(lote([6], null));
      const { result, rerender } = abrir(pedir, lote([1], "c2"), "d2");
      rerender({ primeiro: lote([5], "d2") });
      await waitFor(() => expect(abertas(result.current)).toEqual(["p5", "p6"]));
      expect(pedir.mock.calls).toEqual([["d2"]]);
    });
  });

  it("banco sem o cursor: nem o botão, nem a promessa de que acabou", () => {
    const semCursor = { items: [loja(1)], tem_mais: true, proximo_cursor: null } as never;
    render(<BarberCatalog result={semCursor} search={busca} pedirMais={vi.fn()} />);
    expect(screen.queryByRole("button", { name: BOTAO })).toBeNull();
    expect(screen.queryByText(FIM)).toBeNull();
  });

  it("tem horário: cada grupo consulta e ordena só as suas lojas", async () => {
    const dia = hojeDaPlataforma();
    mocks.consultar.mockImplementation(async ({ data }: { data: { shopIds: string[] } }) => ({
      dia,
      // as pares têm horário
      lojas: data.shopIds.map((shopId) => {
        const tem = Number(shopId.slice(0, 8)) % 2 === 0;
        return { shopId, tem, primeiro: tem ? "10:00" : null };
      }),
    }));
    render(
      <BarberCatalog
        result={lote([1, 2], "c2")}
        search={{ ...busca, servico: "Corte em grupo", data: dia }}
        pedirMais={vi.fn().mockResolvedValue(lote([3, 4], null))}
      />,
    );
    await waitFor(() => expect(nomes()).toEqual(["Loja 2", "Loja 1"]));
    clicar();
    await waitFor(() => expect(nomes()).toEqual(["Loja 2", "Loja 1", "Loja 4", "Loja 3"]));
    expect(mocks.consultar.mock.calls.map(([p]) => p.data.shopIds)).toEqual([
      [ID(1), ID(2)],
      [ID(3), ID(4)],
    ]);
    // o cabeçalho muda um instante depois da lista: o resumo do lote chega por efeito
    expect(await screen.findByText("Com horário primeiro em cada grupo carregado")).toBeTruthy();
    expect(screen.getByText(/^2 de 4 estabelecimentos/)).toBeTruthy();
  });

  it("perto de mim: pede com a mesma posição, raio e filtros; sair devolve os lotes da cidade", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (ok: PositionCallback) =>
          ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition),
      },
    });
    try {
      mocks.buscar.mockResolvedValueOnce(lote([7], "g2")).mockResolvedValueOnce(lote([8], null));
      render(
        <BarberCatalog
          result={lote([1], "c2")}
          search={{ ...busca, servico: "Barba" }}
          pedirMais={vi.fn().mockResolvedValue(lote([2], null))}
        />,
      );
      clicar();
      await waitFor(() => expect(nomes()).toHaveLength(2));
      fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
      expect(await screen.findByText("Estabelecimentos a até 10 km de você")).toBeTruthy();
      clicar();
      await waitFor(() => expect(nomes()).toEqual(["Loja 7", "Loja 8"]));
      const [primeiro, segundo] = mocks.buscar.mock.calls.map(([p]) => p.data);
      expect(primeiro.cursor).toBeUndefined();
      expect(segundo).toEqual({ ...primeiro, cursor: "g2" });
      fireEvent.click(screen.getByRole("button", { name: /Sair do perto de mim/ }));
      expect(nomes()).toEqual(["Loja 1", "Loja 2"]);
    } finally {
      Reflect.deleteProperty(navigator, "geolocation");
    }
  });
});

describe("limite no perto de mim e resposta que chega tarde", () => {
  /** uma promessa que o teste solta quando quiser */
  function segurada() {
    let soltar!: (v: never) => void;
    const promessa = new Promise<never>((ok) => (soltar = ok));
    return { promessa, soltar: (v: never) => act(async () => soltar(v)) };
  }
  const comGps = () =>
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (ok: PositionCallback) =>
          ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition),
      },
    });
  afterEach(() => Reflect.deleteProperty(navigator, "geolocation"));

  it("perto de mim, limite de buscas atingido: a lista fica e dá para tentar de novo", async () => {
    comGps();
    mocks.buscar
      .mockResolvedValueOnce(lote([7], "g2"))
      .mockRejectedValueOnce(new Error("rate_limit_exceeded"))
      .mockResolvedValueOnce(lote([8], null));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    await waitFor(() => expect(nomes()).toEqual(["Loja 7"]));
    clicar();
    expect(await screen.findAllByText(FALHA)).toHaveLength(2);
    expect(nomes()).toEqual(["Loja 7"]);
    clicar();
    await waitFor(() => expect(nomes()).toEqual(["Loja 7", "Loja 8"]));
    expect(mocks.buscar.mock.calls.map(([p]) => p.data.cursor)).toEqual([undefined, "g2", "g2"]);
  });

  it("outra busca no meio do pedido: a resposta velha não entra, e o botão da nova funciona", async () => {
    const velha = segurada();
    const pedirMais = vi
      .fn()
      .mockReturnValueOnce(velha.promessa)
      .mockResolvedValueOnce(lote([6], null));
    const tela = (primeiro: never) => (
      <BarberCatalog result={primeiro} search={busca} pedirMais={pedirMais} />
    );
    const { rerender } = render(tela(lote([1], "c2")));
    clicar();
    rerender(tela(lote([5], "d2")));
    expect(nomes()).toEqual(["Loja 5"]);
    await velha.soltar(lote([2], "c3"));
    expect(nomes()).toEqual(["Loja 5"]);
    expect(screen.queryByText(/na lista\./)).toBeNull();
    expect(document.activeElement).toBe(document.body);
    clicar();
    await waitFor(() => expect(nomes()).toEqual(["Loja 5", "Loja 6"]));
    expect(pedirMais.mock.calls).toEqual([["c2"], ["d2"]]);
  });

  it.each([
    [
      "o raio",
      () =>
        fireEvent.change(screen.getByRole("combobox", { name: "Distância máxima" }), {
          target: { value: "25" },
        }),
      { raioKm: 25 },
    ],
    [
      "o dia",
      () => fireEvent.click(screen.getByRole("button", { name: "Hoje" })),
      { raioKm: 10, data: hojeDaPlataforma() },
    ],
  ])("perto de mim, trocar %s no meio do pedido descarta a resposta velha", async (...caso) => {
    const [, trocar, esperado] = caso;
    comGps();
    const velha = segurada();
    mocks.buscar
      .mockResolvedValueOnce(lote([7], "g2"))
      .mockReturnValueOnce(velha.promessa)
      .mockResolvedValueOnce(lote([9], "h2"))
      .mockResolvedValueOnce(lote([10], null));
    mocks.consultar.mockRejectedValue(new Error("fora deste teste"));
    // o filtro de dia só aparece com um serviço escolhido
    render(
      <BarberCatalog
        result={lote([1], "c2")}
        search={{ ...busca, servico: "Corte" }}
        pedirMais={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    await waitFor(() => expect(nomes()).toEqual(["Loja 7"]));
    clicar();
    trocar();
    await waitFor(() => expect(nomes()).toEqual(["Loja 9"]));
    await velha.soltar(lote([8], "g3"));
    expect(nomes()).toEqual(["Loja 9"]);
    clicar();
    await waitFor(() => expect(nomes()).toEqual(["Loja 9", "Loja 10"]));
    expect(mocks.buscar.mock.lastCall?.[0].data).toMatchObject({ ...esperado, cursor: "h2" });
  });

  it("sair do perto de mim no meio do pedido: a lista da cidade fica como estava", async () => {
    comGps();
    const velha = segurada();
    mocks.buscar.mockResolvedValueOnce(lote([7], "g2")).mockReturnValueOnce(velha.promessa);
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    await waitFor(() => expect(nomes()).toEqual(["Loja 7"]));
    clicar();
    fireEvent.click(screen.getByRole("button", { name: /Sair do perto de mim/ }));
    await velha.soltar(lote([8], null));
    expect(nomes()).toEqual(["Loja 1"]);
    expect(screen.getByRole("button", { name: BOTAO })).toBeTruthy();
    expect(screen.queryByText(/na lista\./)).toBeNull();
  });

  it("sair da tela no meio do pedido: não pede o lote seguinte nem guarda o que chegou", async () => {
    const velha = segurada();
    const pedirMais = vi.fn().mockReturnValueOnce(velha.promessa);
    const { unmount } = render(
      <BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />,
    );
    // a tela só guarda depois de calcular o resumo da busca; "pagehide" guarda na hora
    await waitFor(() => {
      fireEvent(window, new Event("pagehide"));
      expect(window.sessionStorage.getItem("brizu-lista-aberta")).not.toBeNull();
    });
    window.sessionStorage.clear();
    clicar();
    unmount();
    const aoSair = window.sessionStorage.getItem("brizu-lista-aberta");
    expect(JSON.parse(aoSair ?? "null")).toMatchObject({ lotes: 1 });
    await velha.soltar(lote([2], "c3"));
    expect(pedirMais).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem("brizu-lista-aberta")).toBe(aoSair);
  });

  it.each([
    ["que já tinha chegado", false],
    ["que chega com o perto de mim aberto", true],
  ])("voltar do perto de mim não repete o foco nem o aviso do lote %s", async (_caso, tarde) => {
    comGps();
    const cidade = segurada();
    const pedirMais = tarde
      ? vi.fn().mockReturnValueOnce(cidade.promessa)
      : vi.fn().mockResolvedValueOnce(lote([2], null));
    mocks.buscar.mockResolvedValueOnce(lote([7], null));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    clicar();
    if (!tarde) await screen.findByText("Mais 1 estabelecimento. 2 na lista.");
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    await waitFor(() => expect(nomes()).toEqual(["Loja 7"]));
    if (tarde) await cidade.soltar(lote([2], null));
    const sair = screen.getByRole("button", { name: /Sair do perto de mim/ });
    sair.focus();
    fireEvent.click(sair);
    expect(nomes()).toEqual(["Loja 1", "Loja 2"]);
    expect((document.activeElement as HTMLElement).dataset.perfil).toBeUndefined();
    expect(screen.queryByText(/na lista\./)).toBeNull();
  });
});

describe("voltar da loja para a lista", () => {
  const GUARDADO = "brizu-lista-aberta";
  const guardado = () => JSON.parse(window.sessionStorage.getItem(GUARDADO) ?? "null");
  const chaveDe = (entrada = "entrada-1", filtros: object = busca) =>
    resumoDoPedido({ entrada, filtros });
  const guardar = (chave: string | null, lotes: number) =>
    window.sessionStorage.setItem(GUARDADO, JSON.stringify({ chave, lotes }));
  /** cursor cN pede a loja N; sempre há mais */
  const semFim = () =>
    vi.fn(async (cursor: string) => {
      const n = Number(cursor.slice(1));
      return lote([n], `c${n + 1}`);
    });
  /** o resumo é assíncrono: dá tempo de ele sair e de uma volta indevida começar */
  const assentar = () => act(() => new Promise((ok) => setTimeout(ok, 100)));

  it("ao sair, guarda só quantos lotes e um resumo: nada do que a pessoa digitou", async () => {
    const digitada = { ...busca, q: "Maria 11999999999", bairro: "Cambuí" };
    render(<BarberCatalog result={lote([1], "c2")} search={digitada} pedirMais={semFim()} />);
    clicar();
    await waitFor(() => expect(nomes()).toHaveLength(2));
    await assentar();
    window.dispatchEvent(new Event("pagehide"));
    expect(guardado()).toEqual({ chave: await chaveDe("entrada-1", digitada), lotes: 2 });
    expect(guardado().chave).toMatch(/^[0-9a-f]{64}$/);
  });

  it("na volta, refaz os lotes na altura que o roteador lembra, sem roubar o foco nem anunciar", async () => {
    guardar(await chaveDe(), 3);
    mocks.altura.mockReturnValue({ scrollX: 0, scrollY: 1800 });
    // rolar antes de as lojas estarem na tela pararia no meio do caminho
    let naTelaAoRolar = 0;
    vi.mocked(window.scrollTo).mockImplementation(() => void (naTelaAoRolar = nomes().length));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={semFim()} />);
    await waitFor(() => expect(nomes()).toEqual(["Loja 1", "Loja 2", "Loja 3"]));
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith(0, 1800));
    expect(naTelaAoRolar).toBe(3);
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByText(/na lista\./)).toBeNull();
  });

  it("sem altura lembrada: refaz os lotes e não joga a pessoa para o topo", async () => {
    guardar(await chaveDe(), 2);
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={semFim()} />);
    await waitFor(() => expect(nomes()).toEqual(["Loja 1", "Loja 2"]));
    await assentar();
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it("acima do teto: os 5 primeiros e o botão no fim", async () => {
    guardar(await chaveDe(), 12);
    const pedirMais = semFim();
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    await waitFor(() => expect(nomes()).toHaveLength(5));
    await assentar();
    expect(pedirMais).toHaveBeenCalledTimes(4);
    expect(screen.getByRole("button", { name: BOTAO })).toBeTruthy();
  });

  it.each([
    ["a mesma busca aberta de novo (outra entrada do histórico)", "entrada-9", busca],
    ["outra busca", "entrada-1", { ...busca, bairro: "Centro" }],
  ])("%s começa do começo", async (_caso, entrada, filtros) => {
    guardar(await chaveDe(entrada, filtros), 3);
    const pedirMais = semFim();
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    await assentar();
    expect(pedirMais).not.toHaveBeenCalled();
  });

  it("sair no meio da volta não troca o guardado pelo que está pela metade", async () => {
    const chave = await chaveDe();
    guardar(chave, 4);
    const pedirMais = vi.fn().mockReturnValue(new Promise(() => {}));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    await waitFor(() => expect(pedirMais).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("pagehide"));
    expect(guardado()).toEqual({ chave, lotes: 4 });
  });

  it("sair logo depois de a volta terminar, antes de a tela contar os lotes, guarda os refeitos", async () => {
    const chave = await chaveDe();
    guardar(chave, 3);
    const refazer = vi.fn().mockResolvedValue(true);
    // a contagem da tela ainda é a do primeiro lote
    renderHook(() => useVoltaParaALista({ ligado: true, busca, lotes: 1, refazer }));
    await assentar();
    expect(refazer).toHaveBeenCalledWith(2);
    window.dispatchEvent(new Event("pagehide"));
    expect(guardado()).toEqual({ chave, lotes: 3 });
  });

  it("quem já rolou a tela fica onde está; falha na volta não vira aviso", async () => {
    const chave = await chaveDe();
    guardar(chave, 3);
    mocks.altura.mockReturnValue({ scrollX: 0, scrollY: 1800 });
    const pedirMais = vi
      .fn()
      .mockResolvedValueOnce(lote([2], "c3"))
      .mockRejectedValueOnce(new Error("rede"));
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    fireEvent.wheel(window);
    await waitFor(() => expect(pedirMais).toHaveBeenCalledTimes(2));
    await assentar();
    expect(nomes()).toEqual(["Loja 1", "Loja 2"]);
    expect(screen.getByRole("button", { name: BOTAO })).toBeTruthy();
    expect(screen.queryByText(FALHA)).toBeNull();
    expect(window.scrollTo).not.toHaveBeenCalled();
    // a próxima volta tenta de novo os três, e não os dois que deram certo
    window.dispatchEvent(new Event("pagehide"));
    expect(guardado()).toEqual({ chave, lotes: 3 });
  });

  it("armazenamento estragado: a lista abre normal", async () => {
    window.sessionStorage.setItem(GUARDADO, "{quebrado");
    const pedirMais = semFim();
    render(<BarberCatalog result={lote([1], "c2")} search={busca} pedirMais={pedirMais} />);
    await assentar();
    expect(nomes()).toEqual(["Loja 1"]);
    expect(pedirMais).not.toHaveBeenCalled();
  });
});
