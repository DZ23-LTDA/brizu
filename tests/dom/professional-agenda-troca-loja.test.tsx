import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  shop: { id: "shop-a", timezone: "America/Sao_Paulo" } as { id: string } | null,
  precisaEscolher: false,
  // a carga da B fica segurada até o teste soltar
  segurarB: false,
  soltarB: null as null | (() => void),
  // próximas cargas da agenda que o banco recusa
  agendaComErro: 0,
  // agendamentos com cliente, cuja busca de nome falha (rede)
  nomesComErro: false,
}));

// o quadro de ausências tem funções de servidor próprias; fora desta prova
vi.mock("@/components/agenda/ausencias", () => ({ Ausencias: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  useNavigate: () => vi.fn(),
}));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve({ ok: true, pago: null }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const logs = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: logs.error, warn: logs.warn, info: vi.fn() },
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: mocks.shop,
    shopId: mocks.shop?.id ?? null,
    loading: false,
    precisaEscolher: mocks.precisaEscolher,
  }),
}));
vi.mock("@/components/context-switcher", () => ({
  ContextSwitcher: () => <button type="button">trocar loja</button>,
}));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("@/lib/financeiro/consumption.functions", () => ({ setAppointmentStatusServer: () => {} }));
vi.mock("@/components/agenda/meus-bloqueios", () => ({ MeusBloqueios: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({ QuickBookingDialog: () => null }));
vi.mock("@/lib/agenda-v2.functions", () => ({ checkInPelaEquipe: () => {} }));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({ previaDaFalta: () => {} }));

const amanha = new Date(Date.now() + 86400000);
amanha.setHours(10, 0, 0, 0);

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string) => {
      if (nome === "my_professional_records") {
        return Promise.resolve({
          data: [
            { id: "pro-a", shop_id: "shop-a", active: true },
            { id: "pro-b", shop_id: "shop-b", active: true },
          ],
          error: null,
        });
      }
      if (mocks.nomesComErro) return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve({ data: [], error: null });
    },
    from: (tabela: string) => {
      // o que o cliente escreveu ao agendar (003405): só o horário da A tem
      if (tabela === "brizu_observacoes_do_cliente")
        return {
          select: () => ({
            in: () =>
              Promise.resolve({
                data: [{ appointment_id: "ag-pro-a", texto: "prefiro tesoura" }],
                error: null,
              }),
          }),
        };
      let pro = "";
      const resposta = () => ({
        data: [
          {
            id: `ag-${pro}`,
            starts_at: amanha.toISOString(),
            ends_at: amanha.toISOString(),
            status: "confirmed",
            checked_in_at: null,
            price: pro === "pro-a" ? 50 : 70,
            client_id: mocks.nomesComErro ? "cli-1" : null,
            service_id: null,
          },
        ],
        error: null,
      });
      const q = {
        select: () => q,
        eq: (c: string, v: string) => {
          if (c === "professional_id") pro = v;
          return q;
        },
        gte: () => q,
        lt: () => q,
        in: () => q,
        order: () => {
          if (mocks.agendaComErro > 0) {
            mocks.agendaComErro -= 1;
            return Promise.resolve({ data: null, error: { message: "permission denied" } });
          }
          if (mocks.segurarB && pro === "pro-b") {
            return new Promise((ok) => {
              mocks.soltarB = () => ok(resposta());
            });
          }
          return Promise.resolve(resposta());
        },
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/professional.agenda");

afterEach(cleanup);

describe("Agenda do profissional na troca de loja", () => {
  it("a agenda da A some na troca e só a da B aparece quando chega", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.precisaEscolher = false;
    mocks.segurarB = true;
    const Tela = mocks.componente!;
    const r = render(<Tela />);
    expect(await screen.findByText(/50,00/)).toBeTruthy();
    expect(await screen.findByText("prefiro tesoura", { exact: false })).toBeTruthy();

    mocks.shop = { id: "shop-b" };
    r.rerender(<Tela />);
    // a B ainda não respondeu: nada da A na tela, nem botão de ação
    await waitFor(() => expect(screen.queryByText(/50,00/)).toBeNull());
    expect(screen.queryByRole("button", { name: /chegou|mais ações/i })).toBeNull();

    await waitFor(() => expect(mocks.soltarB).not.toBeNull());
    await act(async () => mocks.soltarB!());
    expect(await screen.findByText(/70,00/)).toBeTruthy();
  });

  it("com várias lojas e nenhuma escolhida, pede a escolha e não carrega nada", async () => {
    mocks.shop = null;
    mocks.precisaEscolher = true;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(screen.getByRole("status").textContent).toMatch(/escolha qual para continuar/i);
    expect(screen.queryByText(/carregando/i)).toBeNull();
  });
  it("consulta recusada: erro com 'Tentar de novo' em vez de 'Sem atendimentos'", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.precisaEscolher = false;
    mocks.segurarB = false;
    mocks.agendaComErro = 1;
    const Tela = mocks.componente!;
    render(<Tela />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toMatch(/não foi possível carregar a sua agenda/i);
    expect(screen.queryByText(/sem atendimentos/i)).toBeNull();
    expect(screen.queryByText(/carregando/i)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText(/50,00/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("se só os nomes falham, a agenda aparece (com 'Cliente') e não vira erro", async () => {
    mocks.shop = { id: "shop-a" };
    mocks.precisaEscolher = false;
    mocks.segurarB = false;
    mocks.agendaComErro = 0;
    mocks.nomesComErro = true;
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText(/50,00/)).toBeTruthy();
    expect(screen.getByText(/^Cliente/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Chegou" })).toBeTruthy();
    // a causa fica no log (mensagem do erro), não um "{}" vazio
    expect(logs.warn).toHaveBeenCalledWith(
      expect.stringMatching(/nomes dos clientes/),
      expect.objectContaining({ tipo: "TypeError", message: "Failed to fetch" }),
    );
    mocks.nomesComErro = false;
  });
});
