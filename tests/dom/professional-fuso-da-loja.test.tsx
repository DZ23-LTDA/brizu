/**
 * A área do profissional no fuso da LOJA (F2.5 do fuso por estabelecimento). São 23:30 do dia 30 de
 * novembro em Manaus; em Brasília já é 1º de dezembro. O "hoje", o mês da comissão, os 14 dias da
 * agenda e as horas escritas são os da loja, em qualquer fuso do aparelho.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  telas: {} as Record<string, () => ReactNode>,
  loja: { id: "loja-m", timezone: "America/Manaus" },
  filtros: [] as string[],
  rotinas: [] as unknown[],
  google: {
    professionalId: "pro-m",
    state: "CONNECTED" as const,
    googleAccountEmail: null,
    calendarId: null,
    calendarName: null,
    mode: "GOOGLE_SYNC" as const,
    lastSyncedAt: "2026-12-01T03:20:00.000Z",
    errorMessage: null,
  },
}));

vi.mock("@/components/conta/cartao-acessos-do-suporte", () => ({
  CartaoAcessosDoSuporte: () => null,
}));

// o quadro de ausências tem funções de servidor próprias; fora desta prova
vi.mock("@/components/agenda/ausencias", () => ({ Ausencias: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (caminho: string) => (opcoes: { component: () => ReactNode }) => {
    mocks.telas[caminho] = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.loja,
    shopId: "loja-m",
    loading: false,
    precisaEscolher: false,
  }),
}));
vi.mock("@/components/context-switcher", () => ({ ContextSwitcher: () => null }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/consumption.functions", () => ({ setAppointmentStatusServer: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u-1" } }) }));
vi.mock("@/components/conta/cartao-baixar-meus-dados", () => ({
  CartaoBaixarMeusDados: () => null,
}));
vi.mock("@/components/conta/cartao-excluir-conta", () => ({ CartaoExcluirConta: () => null }));
vi.mock("@/components/conta/cartao-passkeys", () => ({ CartaoPasskeys: () => null }));
vi.mock("@/components/conta/cartao-segundo-fator", () => ({ CartaoSegundoFator: () => null }));
vi.mock("@/components/perfil/foto-de-perfil", () => ({ FotoDePerfil: () => null }));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  getMyCalendarStatus: () => Promise.resolve(mocks.google),
  disconnectMyCalendar: vi.fn(),
  getGoogleAuthUrl: vi.fn(),
}));
vi.mock("@/components/agenda/meus-bloqueios", () => ({ MeusBloqueios: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({ QuickBookingDialog: () => null }));
vi.mock("@/lib/agenda-v2.functions", () => ({ checkInPelaEquipe: vi.fn() }));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({ previaDaFalta: vi.fn() }));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve(null),
}));

vi.mock("@/integrations/supabase/client", () => {
  const LINHAS: Record<string, unknown[]> = {
    appointments: [
      // 23:00 às 23:45 do dia 30 em Manaus (dia 1º, 00:00 às 00:45, em Brasília)
      {
        id: "ag-1",
        starts_at: "2026-12-01T03:00:00.000Z",
        ends_at: "2026-12-01T03:45:00.000Z",
        status: "confirmed",
        checked_in_at: null,
        price: 50,
        client_id: null,
        service_id: null,
      },
    ],
  };
  return {
    supabase: {
      rpc: (nome: string, args?: unknown) => {
        mocks.rotinas.push([nome, args]);
        return Promise.resolve({
          data:
            nome === "my_professional_records"
              ? [{ id: "pro-m", shop_id: "loja-m" }]
              : nome === "brizu_comissoes_minhas"
                ? { mes_centavos: 3000 }
                : nome === "brizu_minha_meta"
                  ? null
                  : [],
          error: null,
        });
      },
      from: (tabela: string) => {
        const resposta = { data: LINHAS[tabela] ?? [], count: 1, error: null };
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "in", "not", "order", "limit", "maybeSingle"])
          q[m] = () => q;
        for (const m of ["gte", "lt"])
          q[m] = (coluna: string, valor: string) => {
            mocks.filtros.push(`${tabela} ${coluna} ${m} ${valor}`);
            return q;
          };
        q.then = (ok: (r: unknown) => unknown) => Promise.resolve(resposta).then(ok);
        return q;
      },
    },
  };
});

const { ProfessionalGoogleCalendar } =
  await import("@/components/admin/professional-google-calendar");
await import("@/routes/_authenticated/professional.index");
await import("@/routes/_authenticated/professional.agenda");
await import("@/routes/_authenticated/professional.perfil");

function abrir(caminho: string) {
  const Tela = mocks.telas[`/_authenticated/${caminho}`];
  if (!Tela) throw new Error(`tela ${caminho} não registrada`);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Tela />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.filtros = [];
  mocks.rotinas = [];
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-12-01T03:30:00.000Z") });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("área do profissional no fuso da loja", () => {
  it("painel: hoje, mês e data são os da loja", async () => {
    abrir("professional/");
    await screen.findByText(/R\$\s*30,00/);
    expect(mocks.filtros).toContain("appointments starts_at gte 2026-11-30T04:00:00.000Z");
    expect(mocks.filtros).toContain("appointments starts_at lt 2026-12-01T04:00:00.000Z");
    // o mês da comissão é calculado no banco, no fuso da loja (20261124003146): a tela só diz qual loja
    expect(mocks.rotinas).toContainEqual(["brizu_comissoes_minhas", { _shop_id: "loja-m" }]);
    expect(mocks.filtros.join()).not.toContain("commissions");
    expect(screen.getByText(/^30 de nov/)).toBeInTheDocument();
  });

  it("agenda: 14 dias da loja, com o dia e a hora de lá", async () => {
    abrir("professional/agenda");
    const dia = await screen.findByText(/segunda-feira, 30 de novembro/i);
    expect(within(dia.parentElement!).getByText("23:00 às 23:45")).toBeInTheDocument();
    expect(mocks.filtros).toEqual([
      "appointments starts_at gte 2026-11-30T04:00:00.000Z",
      "appointments starts_at lt 2026-12-14T04:00:00.000Z",
    ]);
  });

  it("perfil: a última sincronização do Google é na hora da loja", async () => {
    abrir("professional/perfil");
    expect(await screen.findByText("30/11/2026, 23:20")).toBeInTheDocument();
  });

  it("cartão do Google na equipe: a mesma hora da loja", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProfessionalGoogleCalendar
          professionalId="pro-m"
          professionalName="Ana"
          hasSystemAccess
          fuso="America/Manaus"
          status={mocks.google}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/30\/11\/2026, 23:20/)).toBeInTheDocument();
  });
});
