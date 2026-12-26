// Perto de mim: "Aplicar filtros" fora da fase "pronto" refaz a busca por GPS (não navega
// pela URL), e trocar o raio durante uma busca em andamento refaz a busca com o raio novo,
// ignorando a resposta da antiga.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), buscar: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useElementScrollRestoration: () => undefined,
}));
vi.mock("@/lib/loja/catalogo-perto.functions", () => ({
  RAIOS_KM: [5, 10, 25, 50],
  buscarCatalogoPerto: mocks.buscar,
}));

import { BarberCatalog } from "@/components/catalog/barber-catalog";

type Resultado = {
  items: ReturnType<typeof perfil>[];
  tem_mais: boolean;
  proximo_cursor: string | null;
};
const semMais = vi.fn();
const vazio: Resultado = { items: [], tem_mais: false, proximo_cursor: null };
const semFiltro = {
  q: "",
  uf: "",
  cidade: "",
  bairro: "",
  servico: "",
  disponibilidade: "" as "" | "sim",
};

function perfil(nome: string) {
  return {
    profile_id: nome,
    pre_registration_id: null,
    shop_id: nome,
    slug: nome.toLowerCase().replace(/\s+/g, "-"),
    name: nome,
    description: null,
    address: null,
    neighborhood: "Asa Sul",
    city: "Brasília",
    state: "DF",
    phone: null,
    services: [],
    opening_hours: {},
    image_path: null,
    image_url: null,
    claim_state: "CLAIMED" as const,
    published: true,
    booking_enabled: true,
    seo_indexable: true,
    source_kind: "SHOP" as const,
    updated_at: "2026-11-23T00:00:00Z",
    payment_methods: null,
    ramos: ["estetica"],
    distance_km: 1,
  };
}

/** GPS que responde na hora: posição (ok), recusa (nega) ou falha sem sinal. */
function gps(responde: "ok" | "nega" | "sem-sinal") {
  const getCurrentPosition = vi.fn((ok: PositionCallback, erro?: PositionErrorCallback | null) => {
    if (responde === "ok") {
      ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition);
    } else {
      erro?.({
        code: responde === "nega" ? 1 : 2,
        message: "falhou",
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      } as GeolocationPositionError);
    }
  });
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: { getCurrentPosition },
  });
  return getCurrentPosition;
}

/** Estado da permissão de localização que o navegador informa. */
function permissao(estado: PermissionState) {
  Object.defineProperty(navigator, "permissions", {
    configurable: true,
    value: { query: vi.fn().mockResolvedValue({ state: estado }) },
  });
}

/** Consulta de permissão que o teste responde quando quiser. */
function permissaoAdiada() {
  const resposta = adiada<{ state: PermissionState }>();
  Object.defineProperty(navigator, "permissions", {
    configurable: true,
    value: { query: vi.fn(() => resposta.promessa) },
  });
  return resposta;
}

/** Promessa que o teste resolve quando quiser (a resposta de uma busca em voo). */
function adiada<T>() {
  let resolver!: (v: T) => void;
  const promessa = new Promise<T>((r) => {
    resolver = r;
  });
  return { promessa, resolver };
}

function aplicarFiltros() {
  fireEvent.click(screen.getByRole("button", { name: /^Filtros\s*,/ }));
  fireEvent.change(screen.getByLabelText("Serviços"), { target: { value: "Corte" } });
  fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
}

describe("Catálogo: perto de mim refaz a busca", () => {
  beforeEach(() => {
    mocks.navigate.mockReset();
    mocks.buscar.mockReset();
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "geolocation");
    Reflect.deleteProperty(navigator, "permissions");
  });

  it("Aplicar depois de uma busca por perto que falhou refaz a busca por GPS, sem navegar", async () => {
    gps("ok");
    mocks.buscar.mockRejectedValueOnce(new Error("rede")).mockResolvedValue({
      ...vazio,
      items: [perfil("Studio Perto")],
    });
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await screen.findByText(/A busca por perto de você falhou/);

    aplicarFiltros();

    expect(mocks.navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(2));
    expect(mocks.buscar.mock.calls[1][0].data).toMatchObject({
      latitude: -15.8,
      longitude: -47.88,
      service: "Corte",
    });
    // busca nova: começa do primeiro lote
    expect(mocks.buscar.mock.calls[1][0].data.cursor).toBeUndefined();
    expect(await screen.findByText("Studio Perto")).toBeInTheDocument();
  });

  it("Aplicar com a localização recusada e o navegador ainda podendo perguntar pede de novo, sem navegar", async () => {
    const pedido = gps("nega");
    permissao("prompt");
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));
    expect(mocks.buscar).not.toHaveBeenCalled();

    aplicarFiltros();

    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(2));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("Aplicar depois de a pessoa liberar a localização tenta o GPS de novo, sem navegar", async () => {
    const pedido = gps("nega");
    permissao("granted");
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));

    aplicarFiltros();

    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(2));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("Aplicar com a localização negada de vez sai do perto de mim e busca pela cidade, com aviso", async () => {
    const pedido = gps("nega");
    permissao("denied");
    render(
      <BarberCatalog
        pedirMais={semMais}
        result={vazio}
        search={{ ...semFiltro, uf: "df", cidade: "Brasília" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));

    aplicarFiltros();

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
    expect(mocks.navigate.mock.calls[0][0]).toMatchObject({
      to: "/sou-cliente",
      search: { uf: "DF", cidade: "Brasília", servico: "Corte" },
    });
    expect(pedido).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText("Sem acesso à localização: mostrando a busca pela cidade."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sair do perto de mim/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Perto de mim/ })).toBeInTheDocument();
  });

  it("Aplicar com a localização recusada num navegador sem consulta de permissão busca pela cidade", async () => {
    const pedido = gps("nega");
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));

    aplicarFiltros();

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
    expect(pedido).toHaveBeenCalledTimes(1);
  });

  it("trocar o raio enquanto a permissão é consultada cancela a busca pela cidade", async () => {
    const pedido = gps("nega");
    const consulta = permissaoAdiada();
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));

    aplicarFiltros();
    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });
    await act(async () => {
      consulta.resolver({ state: "denied" });
      await consulta.promessa;
    });

    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Sair do perto de mim/ })).toBeInTheDocument();
  });

  it("depois da busca pela cidade, o aviso some na busca seguinte", async () => {
    gps("nega");
    permissao("denied");
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    aplicarFiltros();
    const aviso = "Sem acesso à localização: mostrando a busca pela cidade.";
    expect(await screen.findByText(aviso)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));

    expect(mocks.navigate).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(aviso)).toBeNull();
  });

  it("GPS sem sinal: o primeiro Aplicar tenta de novo, o segundo busca pela cidade", async () => {
    const pedido = gps("sem-sinal");
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));

    aplicarFiltros();
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(2));
    expect(mocks.navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(pedido).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText("Não consegui usar sua localização: mostrando a busca pela cidade."),
    ).toBeInTheDocument();
  });

  it("navegador sem localização: Aplicar busca pela cidade, sem insistir", async () => {
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    expect(await screen.findByText(/Este navegador não informa a localização/)).toBeInTheDocument();

    aplicarFiltros();

    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Sem acesso à localização: mostrando a busca pela cidade."),
    ).toBeInTheDocument();
  });

  it('navegador que diz "prompt" mas recusa sempre: o segundo Aplicar busca pela cidade', async () => {
    const pedido = gps("nega");
    permissao("prompt");
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));

    aplicarFiltros();
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(pedido).toHaveBeenCalledTimes(2);
  });

  it("Aplicar durante uma busca por perto em andamento refaz a busca e ignora a antiga", async () => {
    gps("ok");
    const antiga = adiada<Resultado>();
    mocks.buscar.mockReturnValueOnce(antiga.promessa).mockResolvedValue({
      ...vazio,
      items: [perfil("Resultado Novo")],
    });
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));

    aplicarFiltros();

    expect(mocks.navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(2));
    expect(mocks.buscar.mock.calls[1][0].data).toMatchObject({ service: "Corte" });
    expect(await screen.findByText("Resultado Novo")).toBeInTheDocument();
    // a resposta da busca antiga chega depois e não substitui a nova
    await act(async () => {
      antiga.resolver({ ...vazio, items: [perfil("Resultado Velho")] });
      await antiga.promessa;
    });
    expect(screen.queryByText("Resultado Velho")).toBeNull();
    expect(screen.getByText("Resultado Novo")).toBeInTheDocument();
  });

  it("trocar o raio durante uma busca em andamento refaz a busca com o raio novo e ignora a antiga", async () => {
    gps("ok");
    const antiga = adiada<Resultado>();
    mocks.buscar.mockReturnValueOnce(antiga.promessa).mockResolvedValue({
      ...vazio,
      items: [perfil("A até 25 km")],
    });
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    expect(mocks.buscar.mock.calls[0][0].data).toMatchObject({ raioKm: 10 });

    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });

    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(2));
    expect(mocks.buscar.mock.calls[1][0].data).toMatchObject({ raioKm: 25 });
    expect(await screen.findByText("A até 25 km")).toBeInTheDocument();
    await act(async () => {
      antiga.resolver({ ...vazio, items: [perfil("A até 10 km")] });
      await antiga.promessa;
    });
    expect(screen.queryByText("A até 10 km")).toBeNull();
    expect(screen.getAllByText(/a até 25 km/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Distância máxima")).toHaveValue("25");
  });

  it("Aplicar enquanto o navegador ainda localiza não navega e a busca usa o filtro novo", async () => {
    let entregar!: () => void;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((ok: PositionCallback) => {
          entregar = () =>
            ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition);
        }),
      },
    });
    mocks.buscar.mockResolvedValue(vazio);
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));

    aplicarFiltros();

    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.buscar).not.toHaveBeenCalled();
    await act(async () => entregar());
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    expect(mocks.buscar.mock.calls[0][0].data).toMatchObject({ service: "Corte" });
  });

  it("trocar o raio enquanto o navegador ainda localiza usa o raio novo quando a posição chega", async () => {
    let entregar!: () => void;
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn((ok: PositionCallback) => {
          entregar = () =>
            ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition);
        }),
      },
    });
    mocks.buscar.mockResolvedValue(vazio);
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "50" } });
    expect(mocks.buscar).not.toHaveBeenCalled();
    await act(async () => entregar());
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    expect(mocks.buscar.mock.calls[0][0].data).toMatchObject({ raioKm: 50 });
  });
});
