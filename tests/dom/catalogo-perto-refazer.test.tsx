// Perto de mim: "Aplicar filtros" fora da fase "pronto" refaz a busca por GPS (não navega
// pela URL), e trocar o raio durante uma busca em andamento refaz a busca com o raio novo,
// ignorando a resposta da antiga.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), buscar: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/loja/catalogo-perto.functions", () => ({
  RAIOS_KM: [5, 10, 25, 50],
  buscarCatalogoPerto: mocks.buscar,
}));

import { BarberCatalog } from "@/components/catalog/barber-catalog";

type Resultado = {
  items: ReturnType<typeof perfil>[];
  total: number;
  page: number;
  page_size: number;
};
const vazio: Resultado = { items: [], total: 0, page: 0, page_size: 24 };
const semFiltro = {
  q: "",
  uf: "",
  cidade: "",
  bairro: "",
  servico: "",
  disponibilidade: "" as "" | "sim",
  pagina: 1,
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

/** GPS que responde na hora (ok) ou nega (erro). */
function gps(responde: "ok" | "nega") {
  const getCurrentPosition = vi.fn((ok: PositionCallback, erro?: PositionErrorCallback | null) => {
    if (responde === "ok") {
      ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition);
    } else {
      erro?.({ code: 1, message: "negado" } as GeolocationPositionError);
    }
  });
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: { getCurrentPosition },
  });
  return getCurrentPosition;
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
  });

  it("Aplicar depois de uma busca por perto que falhou refaz a busca por GPS, sem navegar", async () => {
    gps("ok");
    mocks.buscar.mockRejectedValueOnce(new Error("rede")).mockResolvedValue({
      ...vazio,
      items: [perfil("Studio Perto")],
      total: 1,
    });
    render(<BarberCatalog result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await screen.findByText(/A busca por perto de você falhou/);

    aplicarFiltros();

    expect(mocks.navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(2));
    expect(mocks.buscar.mock.calls[1][0].data).toMatchObject({
      latitude: -15.8,
      longitude: -47.88,
      service: "Corte",
      page: 0,
    });
    expect(await screen.findByText("Studio Perto")).toBeInTheDocument();
  });

  it("Aplicar depois de a localização ser negada pede a localização de novo, sem navegar", async () => {
    const pedido = gps("nega");
    render(<BarberCatalog result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));
    expect(mocks.buscar).not.toHaveBeenCalled();

    aplicarFiltros();

    expect(mocks.navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(2));
  });

  it("Aplicar durante uma busca por perto em andamento refaz a busca e ignora a antiga", async () => {
    gps("ok");
    const antiga = adiada<Resultado>();
    mocks.buscar.mockReturnValueOnce(antiga.promessa).mockResolvedValue({
      ...vazio,
      items: [perfil("Resultado Novo")],
      total: 1,
    });
    render(<BarberCatalog result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));

    aplicarFiltros();

    expect(mocks.navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(2));
    expect(mocks.buscar.mock.calls[1][0].data).toMatchObject({ service: "Corte" });
    expect(await screen.findByText("Resultado Novo")).toBeInTheDocument();
    // a resposta da busca antiga chega depois e não substitui a nova
    await act(async () => {
      antiga.resolver({ ...vazio, items: [perfil("Resultado Velho")], total: 1 });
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
      total: 1,
    });
    render(<BarberCatalog result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    expect(mocks.buscar.mock.calls[0][0].data).toMatchObject({ raioKm: 10 });

    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });

    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(2));
    expect(mocks.buscar.mock.calls[1][0].data).toMatchObject({ raioKm: 25, page: 0 });
    expect(await screen.findByText("A até 25 km")).toBeInTheDocument();
    await act(async () => {
      antiga.resolver({ ...vazio, items: [perfil("A até 10 km")], total: 1 });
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
    render(<BarberCatalog result={vazio} search={semFiltro} />);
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
    render(<BarberCatalog result={vazio} search={semFiltro} />);
    fireEvent.click(screen.getByRole("button", { name: /Perto de mim/ }));
    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "50" } });
    expect(mocks.buscar).not.toHaveBeenCalled();
    await act(async () => entregar());
    await waitFor(() => expect(mocks.buscar).toHaveBeenCalledTimes(1));
    expect(mocks.buscar.mock.calls[0][0].data).toMatchObject({ raioKm: 50 });
  });
});
