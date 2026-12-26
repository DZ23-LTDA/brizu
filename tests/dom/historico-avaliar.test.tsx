import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Histórico do cliente: "Avaliar" só no atendimento concluído, de loja ainda não avaliada.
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
    rpc: () => Promise.resolve(mocks.respostas.clients ?? { data: [], error: null }),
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

await import("@/routes/_authenticated/app/historico");

const Historico = () => mocks.componentes["/_authenticated/app/historico"]();

const concluido = {
  id: "ag-1",
  starts_at: "2020-01-10T12:00:00Z",
  price: 60,
  status: "completed",
  shop_id: "loja-1",
  service_id: null,
  professional_id: null,
  service: { name: "Massagem relaxante" },
  professional: { name: "Ana Paula" },
};

beforeEach(() => {
  mocks.chamadas = [];
  mocks.respostas = {
    clients: { data: [{ id: "cliente-1" }], error: null },
    appointments: { data: [concluido], error: null },
    client_booked_shops: { data: [{ id: "loja-1", name: "Studio Bela Forma" }], error: null },
    marketplace_shops: { data: [{ id: "loja-1", slug: "studio-bela" }], error: null },
    shop_reviews: { data: [], error: null },
  };
});
afterEach(cleanup);

const avaliar = () => screen.queryByRole("link", { name: /^Avaliar/ });

describe("/app/historico — Avaliar", () => {
  it("concluído e ainda sem avaliação: leva ao formulário que já existe na página da loja", async () => {
    render(<Historico />);
    await screen.findByText("Massagem relaxante");
    const link = await screen.findByRole("link", { name: /^Avaliar/ });
    expect(link.getAttribute("href")).toBe("/studio-bela#avaliar");
    expect(link.textContent).toContain("Studio Bela Forma"); // o leitor de tela sabe qual loja
    // lê só a avaliação DESTE usuário, nas lojas dos concluídos
    const leitura = mocks.chamadas.find((c) => c.tabela === "shop_reviews");
    expect(leitura?.select).toBe("shop_id");
    expect(leitura?.eq).toEqual(["user_id", "11111111-2222-4333-8444-555555555555"]);
  });

  it("loja já avaliada: sem o botão", async () => {
    mocks.respostas.shop_reviews = { data: [{ shop_id: "loja-1" }], error: null };
    render(<Historico />);
    await screen.findByText("Massagem relaxante");
    expect(avaliar()).toBeNull();
  });

  it("agendamento que não foi concluído (cancelado, falta, confirmado): sem o botão", async () => {
    for (const status of ["canceled", "no_show", "confirmed", "pending"]) {
      cleanup();
      mocks.respostas.appointments = { data: [{ ...concluido, status }], error: null };
      render(<Historico />);
      await screen.findByText("Massagem relaxante");
      expect(avaliar()).toBeNull();
    }
  });

  it("loja fora da vitrine (sem página pública): sem o botão, nada quebrado", async () => {
    mocks.respostas.marketplace_shops = { data: [], error: null };
    render(<Historico />);
    await screen.findByText("Massagem relaxante");
    expect(avaliar()).toBeNull();
  });

  it("falha ao ler as avaliações (erro ou sem rede): a lista aparece e ninguém é convidado às cegas", async () => {
    mocks.respostas.shop_reviews = { data: null, error: { message: "x" } };
    render(<Historico />);
    await screen.findByText("Massagem relaxante");
    expect(avaliar()).toBeNull();
    cleanup();
    mocks.respostas.shop_reviews = { data: null, error: null, rejeita: true };
    render(<Historico />);
    await screen.findByText("Massagem relaxante");
    expect(avaliar()).toBeNull();
  });

  it("vários atendimentos da mesma loja: o botão aparece em cada concluído", async () => {
    mocks.respostas.appointments = {
      data: [concluido, { ...concluido, id: "ag-2", starts_at: "2019-12-01T12:00:00Z" }],
      error: null,
    };
    render(<Historico />);
    await screen.findAllByText("Massagem relaxante");
    expect(await screen.findAllByRole("link", { name: /^Avaliar/ })).toHaveLength(2);
  });
});
