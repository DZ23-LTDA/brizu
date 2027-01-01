import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

/**
 * Tela do /agendar com o catálogo que o loader leu no servidor: o HTML já traz
 * o título e os serviços, o navegador não volta ao spinner nem repete as
 * consultas; sem catálogo, vale a carga de sempre, com as mesmas recusas.
 */
let dadosDaRota: Record<string, unknown> = {};
let slugDaRota = "loja";
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    id: "/agendar/$shopSlug",
    useParams: () => ({ shopSlug: slugDaRota }),
    useLoaderData: () => dadosDaRota,
  }),
  useRouter: () => ({ invalidate: vi.fn() }),
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock("@/components/vitrine/vitrine-isolada", () => ({
  VitrineCabecalho: () => <header>cabeçalho</header>,
  VitrineRodape: ({ oculto }: { oculto?: boolean }) => (
    <footer className={oculto ? "invisible" : ""}>rodapé</footer>
  ),
}));
vi.mock("@/lib/agenda/expediente/dias-fechados.functions", () => ({
  buscarEstadoDiasFechados: vi.fn(),
}));
vi.mock("@/lib/loja/barber-catalog.server", () => ({ getBarberCatalogProfile: vi.fn() }));
const { buscarHorarios } = vi.hoisted(() => ({
  buscarHorarios: vi.fn(async (_: unknown) => ({
    slots: [],
    notes: ["fully_booked"],
    estado: "sem_horarios" as const,
  })),
}));
// só a função de disponibilidade é trocada; as outras server fns seguem com o mock do módulo
vi.mock("@/lib/availability.functions", () => ({ getPublicAvailability: buscarHorarios }));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));

let responderProfissionais = () => {};
let aoConsultar = () => {};
let consultaPendente = false;
const from = vi.fn((_tabela: string) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "abortSignal"]) q[m] = () => q;
  q.maybeSingle = () => Promise.resolve({ data: null, error: null });
  return q;
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from,
    rpc: () => {
      consultaPendente = true;
      aoConsultar();
      const consulta = new Promise((ok) => {
        responderProfissionais = () => ok({ data: [], error: null });
      });
      return Object.assign(consulta, { abortSignal: () => consulta });
    },
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));

const { Route } = await import("@/routes/agendar.$shopSlug");
const Tela = Route.options.component as () => ReactNode;

const CATALOGO = {
  shop: { id: "loja-1", slug: "loja", name: "Loja", phone: null, timezone: "America/Sao_Paulo" },
  services: [
    { id: "s1", name: "Corte feminino", duration_minutes: 60, price: 90, category: "Cabelo" },
  ],
  profissionais: {} as Record<string, Array<{ id: string; name: string }>>,
  precos: [],
};
const ADIANTADOS = {
  ...CATALOGO,
  profissionais: {
    s1: [
      { id: "p1", name: "Ana" },
      { id: "p2", name: "Bia" },
    ],
  },
};
const semCarregando = () => screen.queryByText("Carregando o agendamento");
function servico(html: string) {
  const caixa = document.createElement("div");
  caixa.innerHTML = html;
  return [...caixa.querySelectorAll("button")].find((b) =>
    b.textContent.includes("Corte feminino"),
  )!;
}

describe("/agendar com o catálogo do servidor", () => {
  beforeEach(() => {
    dadosDaRota = { diasFechados: [], diasFechadosIncertos: false, catalogo: CATALOGO };
    slugDaRota = "loja";
    from.mockClear();
    window.sessionStorage.clear();
    consultaPendente = false;
  });
  afterEach(cleanup);

  /** O cliente do Supabase chega sob demanda: a consulta sai depois do render. */
  async function responderAConsulta() {
    await waitFor(() => expect(consultaPendente).toBe(true));
    await act(async () => responderProfissionais());
  }

  it("o HTML do servidor já traz o título e os serviços", () => {
    const html = renderToString(<Tela />);
    expect(html).toContain("Escolha o serviço");
    expect(html).toContain("Corte feminino");
    expect(html).not.toContain("Carregando o agendamento");
    // antes da hidratação o toque se perderia: o botão sai desligado
    expect(servico(html).disabled).toBe(true);
  });

  it("no navegador não volta ao spinner nem repete as consultas", async () => {
    render(<Tela />);
    expect(semCarregando()).toBeNull();
    await new Promise((ok) => setTimeout(ok, 20));
    expect(semCarregando()).toBeNull();
    expect(screen.getByText("Corte feminino")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Corte feminino/ }).disabled).toBe(
      false,
    );
    expect(from).not.toHaveBeenCalled();
  });

  it("sem catálogo (loader falhou ou loja recusada): carga e recusa de sempre", async () => {
    dadosDaRota = { diasFechados: [], diasFechadosIncertos: false, catalogo: null };
    render(<Tela />);
    expect(semCarregando()).toBeTruthy();
    expect(await screen.findByText("Agendamento indisponível")).toBeTruthy();
    expect(from).toHaveBeenCalledWith("marketplace_shops");
  });

  it("ir a outra loja e voltar relê da rede, sem reaproveitar o do HTML", async () => {
    const tela = render(<Tela />);
    slugDaRota = "outra";
    await act(async () => tela.rerender(<Tela />));
    expect(await screen.findByText("Agendamento indisponível")).toBeTruthy();
    from.mockClear();
    slugDaRota = "loja";
    await act(async () => tela.rerender(<Tela />));
    // a loja do HTML pode ter sido despublicada nesse meio-tempo: pergunta de novo
    expect(from).toHaveBeenCalledWith("marketplace_shops");
    expect(screen.queryByText("Corte feminino")).toBeNull();
  });

  it("com rascunho: sem spinner, e a lista não aceita toque até ele ser aplicado", async () => {
    window.sessionStorage.setItem(
      "bookingDraft",
      JSON.stringify({ shopSlug: "loja", shopId: "loja-1", serviceId: "s1" }),
    );
    render(<Tela />);
    expect(semCarregando()).toBeNull();
    const botao = screen.getByRole<HTMLButtonElement>("button", { name: /Corte feminino/ });
    expect(botao.disabled).toBe(true);
    await responderAConsulta();
    expect(semCarregando()).toBeNull();
    expect(screen.queryByText("Escolha o serviço")).toBeNull();
  });

  it("com rascunho: o rodapé fica oculto enquanto a etapa troca e volta depois (sem pular na tela)", async () => {
    window.sessionStorage.setItem(
      "bookingDraft",
      JSON.stringify({ shopSlug: "loja", shopId: "loja-1", serviceId: "s1" }),
    );
    render(<Tela />);
    const rodape = () => document.querySelector("footer")!;
    expect(rodape().className).toContain("invisible");
    await responderAConsulta();
    expect(rodape().className).not.toContain("invisible");
  });

  it("sem rascunho: o rodapé nunca fica oculto", () => {
    render(<Tela />);
    expect(document.querySelector("footer")!.className).not.toContain("invisible");
  });

  it("profissionais do HTML: o 1º toque não consulta; o seguinte consulta de novo", async () => {
    dadosDaRota = { diasFechados: [], diasFechadosIncertos: false, catalogo: ADIANTADOS };
    let consultas = 0;
    responderProfissionais = () => {};
    aoConsultar = () => (consultas += 1);
    render(<Tela />);
    const tocar = () =>
      act(async () => screen.getByRole("button", { name: /Corte feminino/ }).click());
    await tocar();
    expect(screen.getByText("Escolha o profissional")).toBeTruthy();
    expect(screen.getByText("Ana")).toBeTruthy();
    expect(consultas).toBe(0);
    await act(async () => screen.getByRole("button", { name: /voltar/i }).click());
    await tocar();
    expect(consultas).toBe(1);
  });

  const tocarNoCorte = () =>
    act(async () => screen.getByRole("button", { name: /Corte feminino/ }).click());

  it("aba parada há mais de um minuto: o 1º toque consulta a rede", async () => {
    dadosDaRota = { diasFechados: [], diasFechadosIncertos: false, catalogo: ADIANTADOS };
    let consultas = 0;
    aoConsultar = () => (consultas += 1);
    const agora = Date.now();
    const relogio = vi.spyOn(Date, "now").mockReturnValue(agora);
    render(<Tela />);
    relogio.mockReturnValue(agora + 61_000);
    await tocarNoCorte();
    expect(consultas).toBe(1);
    relogio.mockRestore();
  });

  it("depois de restaurar um rascunho pela rede, o HTML não volta a valer", async () => {
    dadosDaRota = { diasFechados: [], diasFechadosIncertos: false, catalogo: ADIANTADOS };
    window.sessionStorage.setItem(
      "bookingDraft",
      JSON.stringify({ shopSlug: "loja", shopId: "loja-1", serviceId: "s1" }),
    );
    let consultas = 0;
    aoConsultar = () => (consultas += 1);
    render(<Tela />);
    await responderAConsulta();
    await act(async () => screen.getByRole("button", { name: /voltar/i }).click());
    consultas = 0;
    await tocarNoCorte();
    expect(consultas).toBe(1);
  });

  it("na tela da data, pede os horários dos DOIS primeiros dias abertos, só no navegador", async () => {
    dadosDaRota = {
      diasFechados: [],
      diasFechadosIncertos: false,
      catalogo: { ...CATALOGO, profissionais: { s1: [{ id: "p1", name: "Ana" }] } },
    };
    buscarHorarios.mockClear();
    // o HTML do servidor não pede nada
    renderToString(<Tela />);
    expect(buscarHorarios).not.toHaveBeenCalled();
    render(<Tela />);
    await act(async () => screen.getByRole("button", { name: /Corte feminino/ }).click());
    await waitFor(() => expect(buscarHorarios).toHaveBeenCalledTimes(2));
    const pedidos = buscarHorarios.mock.calls.map(
      ([a]) => (a as { data: { dateISO: string; professionalId: string } }).data,
    );
    expect(pedidos.every((p) => p.professionalId === "p1")).toBe(true);
    expect(new Set(pedidos.map((p) => p.dateISO)).size).toBe(2);
  });

  it("catálogo de outra loja não é aproveitado", async () => {
    dadosDaRota = {
      diasFechados: [],
      diasFechadosIncertos: false,
      catalogo: { ...CATALOGO, shop: { ...CATALOGO.shop, slug: "outra" } },
    };
    render(<Tela />);
    expect(await screen.findByText("Agendamento indisponível")).toBeTruthy();
    expect(from).toHaveBeenCalledWith("marketplace_shops");
  });
});
