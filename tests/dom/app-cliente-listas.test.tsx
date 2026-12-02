import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Área do cliente (/app, /app/historico, /app/pontos e /app/fidelidade): a lista vem do banco e
//  - a loja NÃO pode ir como embed (appointments não tem chave estrangeira para a
//    view marketplace_shops: o PostgREST recusava a consulta inteira, PGRST200);
//  - a ficha do cliente é achada pelos DOIS vínculos (auth_user_id ou user_id);
//  - falha de leitura vira aviso com "Tentar de novo", nunca lista vazia.
type Resposta = { data: unknown; error: unknown; rejeita?: boolean };
const mocks = vi.hoisted(() => ({
  componentes: {} as Record<string, () => ReactNode>,
  respostas: {} as Record<string, Resposta>,
  chamadas: [] as Array<{ tabela: string; select: string; or?: string; eq?: [string, string] }>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (caminho: string) => (opcoes: { component: () => ReactNode }) => {
    mocks.componentes[caminho] = opcoes.component;
    return opcoes;
  },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "11111111-2222-4333-8444-555555555555" } }),
}));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], loading: false }),
}));
vi.mock("@/components/app/appointment-actions", () => ({ AppointmentActions: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const chamada: (typeof mocks.chamadas)[number] = { tabela, select: "" };
      mocks.chamadas.push(chamada);
      // "rejeita" simula falha de rede/cancelamento: a Promise rejeita em vez de
      // resolver com { error }
      const resposta = () => {
        const r = mocks.respostas[tabela] ?? { data: [], error: null };
        return r.rejeita ? Promise.reject(new Error("rede caiu")) : Promise.resolve(r);
      };
      // toda etapa devolve a própria consulta, que pode ser aguardada em
      // qualquer ponto da cadeia (como o construtor de consultas do supabase-js)
      const consulta: Record<string, unknown> = {
        select: (colunas: string) => {
          chamada.select = colunas;
          return consulta;
        },
        or: (filtro: string) => {
          chamada.or = filtro;
          return consulta;
        },
        eq: (coluna: string, valor: string) => {
          chamada.eq = [coluna, valor];
          return consulta;
        },
        in: () => consulta,
        gte: () => consulta,
        lt: () => consulta,
        not: () => consulta,
        order: () => consulta,
        limit: () => consulta,
        then: (ok: (r: Resposta) => unknown, erro?: (e: unknown) => unknown) =>
          resposta().then(ok, erro),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/app/index");
await import("@/routes/_authenticated/app/historico");
await import("@/routes/_authenticated/app/pontos");
await import("@/routes/_authenticated/app/fidelidade");
const Inicio = () => mocks.componentes["/_authenticated/app/"]();
const Historico = () => mocks.componentes["/_authenticated/app/historico"]();
const Pontos = () => mocks.componentes["/_authenticated/app/pontos"]();
const Fidelidade = () => mocks.componentes["/_authenticated/app/fidelidade"]();

const agendamento = {
  id: "ag-1",
  starts_at: "2099-01-10T12:00:00Z",
  price: 60,
  status: "confirmed",
  shop_id: "loja-1",
  service: { name: "Design de sobrancelha" },
  professional: { name: "Ana Paula" },
};

beforeEach(() => {
  mocks.chamadas = [];
  mocks.respostas = {
    clients: { data: [{ id: "cliente-1" }], error: null },
    appointments: { data: [agendamento], error: null },
    marketplace_shops: { data: [{ id: "loja-1", name: "Studio Bela Forma" }], error: null },
  };
});

describe("/app — próximos agendamentos", () => {
  it("lista o agendamento com o nome da loja buscado à parte, sem embed de marketplace_shops", async () => {
    render(<Inicio />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    expect(screen.getByText("Studio Bela Forma")).toBeTruthy();
    const consulta = mocks.chamadas.find((c) => c.tabela === "appointments");
    expect(consulta?.select).not.toContain("marketplace_shops");
    expect(consulta?.select).toContain("shop_id");
  });

  it("acha a ficha do cliente pelos dois vínculos", async () => {
    render(<Inicio />);
    await screen.findByText(/Design de sobrancelha/);
    const clientes = mocks.chamadas.find((c) => c.tabela === "clients");
    expect(clientes?.or).toBe(
      "auth_user_id.eq.11111111-2222-4333-8444-555555555555,user_id.eq.11111111-2222-4333-8444-555555555555",
    );
  });

  it("falha na leitura vira aviso com tentar de novo, não lista vazia", async () => {
    mocks.respostas.appointments = { data: null, error: { code: "PGRST200" } };
    render(<Inicio />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Você não tem agendamentos futuros.")).toBeNull();
    mocks.respostas.appointments = { data: [agendamento], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
  });

  it("sem o nome da loja (leitura falhou), a lista aparece com aviso e tentar de novo", async () => {
    mocks.respostas.marketplace_shops = { data: null, error: { code: "42501" } };
    render(<Inicio />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("O nome da loja não carregou agora.");
    mocks.respostas.marketplace_shops = {
      data: [{ id: "loja-1", name: "Studio Bela Forma" }],
      error: null,
    };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Studio Bela Forma")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("/app/historico", () => {
  beforeEach(() => {
    mocks.respostas.appointments = {
      data: [{ ...agendamento, starts_at: "2020-01-10T12:00:00Z" }],
      error: null,
    };
  });

  it("acha a ficha pelos dois vínculos (antes só user_id: histórico vazio para auth_user_id)", async () => {
    render(<Historico />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    const clientes = mocks.chamadas.find((c) => c.tabela === "clients");
    expect(clientes?.or).toBe(
      "auth_user_id.eq.11111111-2222-4333-8444-555555555555,user_id.eq.11111111-2222-4333-8444-555555555555",
    );
    expect(clientes?.eq).toBeUndefined();
  });

  it("falha na leitura vira aviso, não 'Sem histórico ainda'", async () => {
    mocks.respostas.clients = { data: null, error: { code: "57014" } };
    render(<Historico />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Sem histórico ainda.")).toBeNull();
  });

  it("sem ficha de cliente e sem erro, mostra 'Sem histórico ainda'", async () => {
    mocks.respostas.clients = { data: [], error: null };
    render(<Historico />);
    await waitFor(() => expect(screen.getByText("Sem histórico ainda.")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("listas vazias e casos de borda", () => {
  it("/app sem agendamento futuro mostra a lista vazia só depois da resposta", async () => {
    mocks.respostas.appointments = { data: [], error: null };
    render(<Inicio />);
    await waitFor(() =>
      expect(screen.getByText("Você não tem agendamentos futuros.")).toBeTruthy(),
    );
  });

  it("loja fora da vitrine (200 sem a linha) também mostra o aviso do nome", async () => {
    mocks.respostas.marketplace_shops = { data: [], error: null };
    render(<Inicio />);
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("O nome da loja não carregou agora.");
  });
});

const DOIS_VINCULOS =
  "auth_user_id.eq.11111111-2222-4333-8444-555555555555,user_id.eq.11111111-2222-4333-8444-555555555555";
const conta = { shop_id: "loja-1", points: 120, cashback_cents: 500, tier: "bronze" };

describe("/app/pontos", () => {
  beforeEach(() => {
    mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
  });

  it("lista os pontos com o nome da loja à parte, sem embed, e pelos dois vínculos", async () => {
    render(<Pontos />);
    expect(await screen.findByText("Studio Bela Forma")).toBeTruthy();
    expect(screen.getByText("120 pts")).toBeTruthy();
    const contas = mocks.chamadas.find((c) => c.tabela === "loyalty_accounts");
    expect(contas?.select).not.toContain("marketplace_shops");
    expect(mocks.chamadas.find((c) => c.tabela === "clients")?.or).toBe(DOIS_VINCULOS);
  });

  it("falha na leitura vira aviso com tentar de novo, nunca a mensagem de sem pontos", async () => {
    mocks.respostas.loyalty_accounts = { data: null, error: { code: "PGRST200" } };
    render(<Pontos />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/Você ainda não tem pontos/)).toBeNull();
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("120 pts")).toBeTruthy();
  });

  it("loja sem nome (fora da vitrine) mostra a conta e o aviso discreto", async () => {
    mocks.respostas.marketplace_shops = { data: [], error: null };
    render(<Pontos />);
    expect(await screen.findByText("120 pts")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("O nome da loja não carregou agora.");
  });
});

describe("/app/fidelidade", () => {
  beforeEach(() => {
    mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    mocks.respostas.loyalty_rewards = { data: [], error: null };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
  });

  it("carrega sem embed de marketplace_shops e acha a ficha pelos dois vínculos", async () => {
    render(<Fidelidade />);
    await waitFor(() =>
      expect(mocks.chamadas.some((c) => c.tabela === "loyalty_accounts")).toBe(true),
    );
    const contas = mocks.chamadas.find((c) => c.tabela === "loyalty_accounts");
    expect(contas?.select).not.toContain("marketplace_shops");
    expect(mocks.chamadas.find((c) => c.tabela === "clients")?.or).toBe(DOIS_VINCULOS);
    await waitFor(() => expect(screen.queryByText(/não faz parte de nenhum clube/)).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("falha na leitura vira aviso, nunca a mensagem de sem clube", async () => {
    mocks.respostas.loyalty_rewards = { data: null, error: { code: "57014" } };
    render(<Fidelidade />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/não faz parte de nenhum clube/)).toBeNull();
  });

  it("sem ficha de cliente e sem erro, mostra o convite do primeiro atendimento", async () => {
    mocks.respostas.clients = { data: [], error: null };
    render(<Fidelidade />);
    expect(await screen.findByText(/não faz parte de nenhum clube/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("rejeição de Promise e fichas repetidas", () => {
  beforeEach(() => {
    mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
    mocks.respostas.loyalty_accounts = { data: [conta], error: null };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
    mocks.respostas.loyalty_rewards = { data: [], error: null };
  });

  it("/app: rejeição vira aviso (sem spinner eterno) e tentar de novo recupera", async () => {
    mocks.respostas.appointments = { data: null, error: null, rejeita: true };
    render(<Inicio />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    mocks.respostas.appointments = { data: [agendamento], error: null };
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/Design de sobrancelha/)).toBeTruthy();
  });

  it("/app/historico, /app/pontos e /app/fidelidade: rejeição vira aviso", async () => {
    mocks.respostas.clients = { data: null, error: null, rejeita: true };
    for (const Tela of [Historico, Pontos, Fidelidade]) {
      const { unmount } = render(<Tela />);
      expect(await screen.findByRole("alert")).toBeTruthy();
      unmount();
    }
  });

  it("/app/pontos: duas fichas na mesma loja aparecem como uma loja, com a soma", async () => {
    mocks.respostas.clients = {
      data: [
        { id: "cliente-1", shop_id: "loja-1" },
        { id: "cliente-2", shop_id: "loja-1" },
      ],
      error: null,
    };
    mocks.respostas.loyalty_accounts = {
      data: [conta, { ...conta, points: 30, cashback_cents: 100, tier: "silver" }],
      error: null,
    };
    render(<Pontos />);
    expect(await screen.findAllByText("Studio Bela Forma")).toHaveLength(1);
    expect(screen.getAllByText("150 pts")).toHaveLength(1);
  });
});

describe("/app/fidelidade: recompensa olha só a conta da loja dela", () => {
  beforeEach(() => {
    mocks.respostas.clients = {
      data: [
        { id: "cliente-1", shop_id: "loja-1" },
        { id: "cliente-2", shop_id: "loja-2" },
      ],
      error: null,
    };
    mocks.respostas.loyalty_accounts = {
      data: [
        { shop_id: "loja-1", points: 50, cashback_cents: 0, tier: "bronze" },
        { shop_id: "loja-2", points: 50, cashback_cents: 0, tier: "bronze" },
      ],
      error: null,
    };
    mocks.respostas.loyalty_rewards = {
      data: [
        {
          id: "r-1",
          shop_id: "loja-1",
          name: "Corte grátis",
          description: null,
          cost_points: 100,
          min_tier: null,
        },
      ],
      error: null,
    };
    mocks.respostas.loyalty_transactions = { data: [], error: null };
  });

  it("50 pontos em cada loja não liberam recompensa de 100 de uma delas", async () => {
    render(<Fidelidade />);
    expect((await screen.findByText(/para resgatar/)).textContent).toContain("50 pontos");
    expect(screen.queryByText(/Você já pode resgatar/)).toBeNull();
  });
});

it("/app/pontos: rejeição só na consulta dos nomes mantém a lista e mostra o aviso discreto", async () => {
  mocks.respostas.clients = { data: [{ id: "cliente-1", shop_id: "loja-1" }], error: null };
  mocks.respostas.loyalty_accounts = { data: [conta], error: null };
  mocks.respostas.loyalty_transactions = { data: [], error: null };
  mocks.respostas.marketplace_shops = { data: null, error: null, rejeita: true };
  render(<Pontos />);
  expect(await screen.findByText("120 pts")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("O nome da loja não carregou agora.");
  expect(screen.queryByRole("alert")).toBeNull();
});
