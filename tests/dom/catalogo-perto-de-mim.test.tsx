import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  buscar: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useElementScrollRestoration: () => undefined,
}));
vi.mock("@/lib/loja/catalogo-perto.functions", () => ({
  RAIOS_KM: [5, 10, 25, 50],
  buscarCatalogoPerto: mocks.buscar,
}));

import { BarberCatalog } from "@/components/catalog/barber-catalog";
import { formatarDistancia } from "@/components/catalog/lote-da-lista";

const semMais = vi.fn();
const vazio = { items: [], tem_mais: false, proximo_cursor: null };
const busca = {
  q: "",
  uf: "",
  cidade: "",
  bairro: "",
  servico: "",
  disponibilidade: "" as const,
};

function perfil(nome: string, km: number) {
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
    distance_km: km,
  };
}

function mockGeo(impl: (ok: PositionCallback, erro: PositionErrorCallback) => void) {
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: { getCurrentPosition: vi.fn(impl) },
  });
}

describe("formatarDistancia", () => {
  it("mostra metros abaixo de 1 km e km com uma casa", () => {
    expect(formatarDistancia(0.04)).toBe("a 100 m");
    expect(formatarDistancia(0.46)).toBe("a 500 m");
    expect(formatarDistancia(2.17)).toBe("a 2,2 km");
    expect(formatarDistancia(null)).toBeNull();
  });
});

describe("Catálogo: perto de mim", () => {
  beforeEach(() => {
    mocks.buscar.mockReset();
    mocks.navigate.mockReset();
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "geolocation");
  });

  it("busca pelo GPS, ordena por distância e não põe a posição na URL", async () => {
    mockGeo((ok) =>
      ok({ coords: { latitude: -15.8001234, longitude: -47.8809876 } } as GeolocationPosition),
    );
    mocks.buscar.mockResolvedValue({
      items: [perfil("Studio Bela Forma", 2.17)],
      tem_mais: false,
      proximo_cursor: null,
    });

    render(<BarberCatalog pedirMais={semMais} result={vazio} search={busca} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));

    expect(await screen.findByText("Studio Bela Forma")).toBeInTheDocument();
    expect(screen.getByText(/a 2,2 km/)).toBeInTheDocument();
    expect(screen.getByText("Mais perto primeiro")).toBeInTheDocument();
    expect(mocks.buscar).toHaveBeenCalledWith({
      data: expect.objectContaining({ latitude: -15.8001234, longitude: -47.8809876, raioKm: 10 }),
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("trocar a distância refaz a busca com o novo raio", async () => {
    mockGeo((ok) => ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition));
    mocks.buscar.mockResolvedValue({ items: [], tem_mais: false, proximo_cursor: null });

    render(<BarberCatalog pedirMais={semMais} result={vazio} search={busca} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    await screen.findByText(/Nada a até 10 km/);

    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });
    await waitFor(() =>
      expect(mocks.buscar).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ raioKm: 25 }),
      }),
    );
  });

  it("resposta antiga que chega depois não sobrescreve a busca mais nova", async () => {
    mockGeo((ok) => ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition));
    let soltarLenta: (v: unknown) => void = () => {};
    mocks.buscar
      .mockResolvedValueOnce({ items: [], tem_mais: false, proximo_cursor: null }) // ativação (10 km)
      .mockImplementationOnce(() => new Promise((r) => (soltarLenta = r))) // 25 km, lenta
      .mockResolvedValueOnce({
        items: [perfil("Mais Nova", 3)],
        tem_mais: false,
        proximo_cursor: null,
      }); // 50 km, rápida

    render(<BarberCatalog pedirMais={semMais} result={vazio} search={busca} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    await screen.findByText(/Nada a até 10 km/);

    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "50" } });
    expect(await screen.findByText("Mais Nova")).toBeInTheDocument();

    soltarLenta({ items: [perfil("Velha", 20)], tem_mais: false, proximo_cursor: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Velha")).toBeNull();
    expect(screen.getByText(/a até 50 km/)).toBeInTheDocument();
  });

  it("trocar o raio enquanto o GPS ainda responde usa o raio novo", async () => {
    let soltarGps: () => void = () => {};
    mockGeo((ok) => {
      soltarGps = () =>
        ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition);
    });
    mocks.buscar.mockResolvedValue({ items: [], tem_mais: false, proximo_cursor: null });

    render(<BarberCatalog pedirMais={semMais} result={vazio} search={busca} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    fireEvent.change(screen.getByLabelText("Distância máxima"), { target: { value: "25" } });
    soltarGps();

    expect(await screen.findByText(/Nada a até 25 km/)).toBeInTheDocument();
    expect(mocks.buscar).toHaveBeenCalledTimes(1);
    expect(mocks.buscar).toHaveBeenCalledWith({ data: expect.objectContaining({ raioKm: 25 }) });
  });

  it("filtros alterados enquanto o GPS responde entram na busca", async () => {
    let soltarGps: () => void = () => {};
    mockGeo((ok) => {
      soltarGps = () =>
        ok({ coords: { latitude: -15.8, longitude: -47.88 } } as GeolocationPosition);
    });
    mocks.buscar.mockResolvedValue({ items: [], tem_mais: false, proximo_cursor: null });

    render(<BarberCatalog pedirMais={semMais} result={vazio} search={busca} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));
    fireEvent.change(screen.getByLabelText("Pesquisar estabelecimentos"), {
      target: { value: "manicure" },
    });
    fireEvent.change(screen.getByLabelText("Serviços"), { target: { value: "gel" } });
    soltarGps();

    await waitFor(() =>
      expect(mocks.buscar).toHaveBeenCalledWith({
        data: expect.objectContaining({ query: "manicure", service: "gel" }),
      }),
    );
  });

  it("permissão negada explica o que fazer e não chama o servidor", async () => {
    mockGeo((_ok, erro) =>
      erro({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 } as GeolocationPositionError),
    );
    render(<BarberCatalog pedirMais={semMais} result={vazio} search={busca} />);
    fireEvent.click(screen.getByRole("button", { name: /perto de mim/i }));

    expect(await screen.findByText(/não liberou a localização/)).toBeInTheDocument();
    expect(mocks.buscar).not.toHaveBeenCalled();
  });
});
