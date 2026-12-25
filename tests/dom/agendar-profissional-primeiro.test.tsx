// @vitest-environment jsdom
// F27-6 fatia 5: a loja pede o profissional antes do serviço.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    id: "/agendar/$shopSlug",
    useParams: () => ({ shopSlug: "loja" }),
    useLoaderData: () => ({ diasFechados: [], diasFechadosIncertos: false }),
  }),
  useRouter: () => ({ invalidate: vi.fn() }),
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock("@/components/vitrine/vitrine-isolada", () => ({
  VitrineCabecalho: () => <header>cabeçalho</header>,
  VitrineRodape: () => <footer>rodapé</footer>,
}));
vi.mock("@/lib/agenda/expediente/dias-fechados.functions", () => ({
  buscarEstadoDiasFechados: vi.fn(),
}));
vi.mock("@/lib/loja/barber-catalog.server", () => ({ getBarberCatalogProfile: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}));

const servico = (id: string, name: string) => ({
  id,
  shop_id: "loja-1",
  name,
  duration_minutes: 30,
  price: 40,
  category: null,
});
const SERVICOS = [servico("sa", "Corte"), servico("sb", "Barba"), servico("sc", "Sem ninguém")];
const EQUIPE = [
  { id: "p1", name: "Ana Maria Souza", photo_url: null, service_ids: ["sa"] },
  { id: "p2", name: "Bia", photo_url: null, service_ids: ["sa", "sb"] },
];
let equipeResposta: { data: unknown; error: unknown } = { data: EQUIPE, error: null };
let equipeNuncaResponde = false;
const pedidos: string[] = [];
const CHAVE_DO_RASCUNHO = "bookingDraft";

const tabela = (nome: string) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "abortSignal"]) q[m] = () => q;
  q.maybeSingle = () =>
    Promise.resolve({
      data: {
        id: "loja-1",
        slug: "loja",
        name: "Loja",
        phone: null,
        timezone: "America/Sao_Paulo",
        booking_start_with_professional: true,
      },
      error: null,
    });
  q.then = (ok: (r: unknown) => unknown) =>
    Promise.resolve({ data: nome === "public_services" ? SERVICOS : [], error: null }).then(ok);
  return q;
};
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: tabela,
    rpc: (nome: string) => {
      if (nome === "list_public_booking_prices") {
        return {
          range: () => ({ abortSignal: () => Promise.resolve({ data: [], error: null }) }),
        } as never;
      }
      pedidos.push(nome);
      const r = Promise.resolve(
        nome === "list_public_booking_team"
          ? equipeResposta
          : nome === "list_public_booking_professionals"
            ? { data: EQUIPE, error: null }
            : { data: true, error: null },
      );
      const pedido =
        equipeNuncaResponde && nome === "list_public_booking_team" ? new Promise(() => {}) : r;
      return Object.assign(pedido, { abortSignal: () => pedido });
    },
    auth: {
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));

const { Route } = await import("@/routes/agendar.$shopSlug");
const Tela = Route.options.component as () => ReactNode;

const tocar = async (nome: RegExp) => {
  const botao = await screen.findByRole("button", { name: nome });
  await act(async () => {
    fireEvent.click(botao);
  });
};
const titulo = (nome: string) => screen.findByRole("heading", { name: nome });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  pedidos.length = 0;
  equipeResposta = { data: EQUIPE, error: null };
  equipeNuncaResponde = false;
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(cleanup);

describe("profissional primeiro", () => {
  it("escolhe a pessoa, depois só os serviços dela, e vai para a data", async () => {
    render(<Tela />);
    await titulo("Escolha o profissional");
    expect(screen.getByText("Passo 1 de 4")).toBeTruthy();
    // sem foto: monograma com as iniciais
    expect(screen.getAllByTestId("monograma").map((m) => m.textContent)).toEqual(["AS", "B"]);

    await tocar(/Ana Maria Souza/);
    await titulo("Escolha o serviço");
    expect(screen.getByText("Passo 2 de 4")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Corte/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Barba/ })).toBeNull();

    await tocar(/Corte/);
    await titulo("Escolha a data");
    // a equipe já trouxe quem faz o quê: nenhum pedido por serviço
    expect(pedidos).not.toContain("list_public_booking_professionals");
  });

  it("sem preferência mostra o que alguém da equipe faz", async () => {
    render(<Tela />);
    await tocar(/Sem preferência/);
    await titulo("Escolha o serviço");
    expect(screen.getByRole("button", { name: /Barba/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sem ninguém/ })).toBeNull();
  });

  it("recarregar com 'sem preferência' e serviço escolhido volta à data", async () => {
    render(<Tela />);
    await tocar(/Sem preferência/);
    await tocar(/Corte/);
    await titulo("Escolha a data");
    cleanup();
    render(<Tela />);
    await titulo("Escolha a data");
    expect(screen.queryByRole("heading", { name: "Escolha o serviço" })).toBeNull();
  });

  it("recarregar antes de escolher o serviço mantém a pessoa", async () => {
    render(<Tela />);
    await tocar(/Ana Maria Souza/);
    await titulo("Escolha o serviço");
    cleanup();
    render(<Tela />);
    await titulo("Escolha o serviço");
    expect(screen.getByRole("button", { name: /Corte/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Barba/ })).toBeNull();
  });

  it("a pessoa guardada saiu da equipe: recomeça pela escolha", async () => {
    render(<Tela />);
    await tocar(/Ana Maria Souza/);
    await titulo("Escolha o serviço");
    cleanup();
    equipeResposta = { data: [EQUIPE[1], { ...EQUIPE[1], id: "p3", name: "Caio" }], error: null };
    render(<Tela />);
    await titulo("Escolha o profissional");
    await waitFor(() => expect(sessionStorage.length).toBe(0));
  });

  it("a pessoa guardada deixou de fazer o serviço: recomeça pela escolha", async () => {
    sessionStorage.setItem(
      CHAVE_DO_RASCUNHO,
      JSON.stringify({
        shopId: "loja-1",
        shopSlug: "loja",
        serviceId: "sa",
        professionalId: "p9",
        date: null,
        time: null,
        duration: 30,
        price: 40,
      }),
    );
    render(<Tela />);
    await titulo("Escolha o profissional");
    expect(sessionStorage.length).toBe(0);
  });

  it("'sem preferência' com alguém já fixado pelo horário não esconde serviços", async () => {
    sessionStorage.setItem(
      CHAVE_DO_RASCUNHO,
      JSON.stringify({
        shopId: "loja-1",
        shopSlug: "loja",
        serviceId: "sa",
        professionalId: "p1",
        semPreferencia: true,
        date: null,
        time: null,
        duration: 30,
        price: 40,
      }),
    );
    render(<Tela />);
    await titulo("Escolha a data");
    await tocar(/^Voltar/);
    await titulo("Escolha o serviço");
    expect(screen.getByRole("button", { name: /Barba/ })).toBeTruthy();
  });

  it("Trocar o profissional volta ao primeiro passo e solta o serviço", async () => {
    render(<Tela />);
    await tocar(/Bia/);
    await tocar(/Barba/);
    await titulo("Escolha a data");
    await tocar(/Trocar profissional/);
    await titulo("Escolha o profissional");
    expect(screen.queryByRole("button", { name: /Trocar serviço/ })).toBeNull();
  });

  it("enquanto a equipe não chega mostra o esqueleto dos cartões", async () => {
    equipeNuncaResponde = true;
    render(<Tela />);
    expect(await screen.findByText("Carregando a equipe")).toBeTruthy();
    expect(screen.getAllByTestId("esqueleto-de-cartao")).toHaveLength(3);
  });

  it("equipe que não carrega: segue pelo serviço, sem travar", async () => {
    equipeResposta = { data: null, error: { message: "caiu" } };
    render(<Tela />);
    await titulo("Escolha o serviço");
    await waitFor(() => expect(screen.queryByText("Carregando a equipe")).toBeNull());
  });
});
