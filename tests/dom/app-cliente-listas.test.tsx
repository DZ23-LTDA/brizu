import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Área do cliente (/app e /app/historico): a lista vem do banco e
//  - a loja NÃO pode ir como embed (appointments não tem chave estrangeira para a
//    view marketplace_shops: o PostgREST recusava a consulta inteira, PGRST200);
//  - a ficha do cliente é achada pelos DOIS vínculos (auth_user_id ou user_id);
//  - falha de leitura vira aviso com "Tentar de novo", nunca lista vazia.
type Resposta = { data: unknown; error: unknown };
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
      const resposta = () => Promise.resolve(mocks.respostas[tabela] ?? { data: [], error: null });
      const consulta: Record<string, unknown> = {
        select: (colunas: string) => {
          chamada.select = colunas;
          return consulta;
        },
        or: (filtro: string) => {
          chamada.or = filtro;
          return resposta();
        },
        eq: (coluna: string, valor: string) => {
          chamada.eq = [coluna, valor];
          return resposta();
        },
        in: () => (tabela === "marketplace_shops" ? resposta() : consulta),
        gte: () => consulta,
        lt: () => consulta,
        not: () => consulta,
        order: () =>
          tabela === "appointments" && chamada.select.includes("shop_id") ? resposta() : consulta,
        limit: () => resposta(),
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/app/index");
await import("@/routes/_authenticated/app/historico");
const Inicio = () => mocks.componentes["/_authenticated/app/"]();
const Historico = () => mocks.componentes["/_authenticated/app/historico"]();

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
