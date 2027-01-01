/**
 * /admin/agenda?dia=AAAA-MM-DD&atendimento=<uuid>: abre no dia do estabelecimento e destaca o horário.
 * Endereço inválido é ignorado; atendimento de outra loja, ou que a pessoa não pode ler, dá na mesma
 * tela de um que não existe. Agora: 23:30 de 24/12 em Manaus, que em Brasília já é 25/12.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Busca = { dia?: string; atendimento?: string };
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  validar: null as null | ((s: Record<string, unknown>) => unknown),
  busca: {} as Record<string, unknown>,
  loja: null as null | { id: string; name: string; timezone: string },
  celular: false,
  leituras: [] as Array<{ loja?: string; colunas: string[] }>,
  navegar: vi.fn(),
  avisos: vi.fn(),
  rolar: vi.fn(),
}));

const DA_LOJA = "11111111-1111-4111-8111-111111111111";
const DE_OUTRA = "22222222-2222-4222-8222-222222222222";
const linha = (id: string, loja: string, cliente: string) => ({
  id,
  shop_id: loja,
  starts_at: "2026-12-25T14:00:00.000Z", // 10:00 de 25/12 em Manaus
  ends_at: "2026-12-25T14:30:00.000Z",
  status: "confirmed",
  price: 80,
  professional_id: "prof-1",
  professional: { name: "Bia" },
  service: { name: "Corte" },
  client: { id: `cli-${cliente}`, name: cliente, phone: "11999999999" },
});
const BANCO = [linha(DA_LOJA, "loja-m", "Ana"), linha(DE_OUTRA, "loja-x", "Zeca")];

// o quadro de ausências tem funções de servidor próprias; fora desta prova
vi.mock("@/components/agenda/ausencias", () => ({ Ausencias: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute:
    () =>
    (opcoes: {
      component: () => ReactNode;
      validateSearch: (s: Record<string, unknown>) => unknown;
    }) => {
      mocks.componente = opcoes.component;
      mocks.validar = opcoes.validateSearch;
      return { ...opcoes, useSearch: () => mocks.busca };
    },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useNavigate: () => mocks.navegar,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/components/lgpd/pedido-no-balcao", () => ({ PedidoNoBalcao: () => null }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja?.id ?? null, loading: false }),
}));
vi.mock("@/hooks/use-celular", () => ({ useCelular: () => mocks.celular }));
vi.mock("@/hooks/use-gerencia-da-loja", () => ({ useGerenciaDaLoja: () => true }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("sonner", () => ({
  toast: {
    error: mocks.avisos,
    success: mocks.avisos,
    info: mocks.avisos,
    warning: mocks.avisos,
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/entitlements", () => ({
  fetchEntitlements: () => Promise.resolve(null),
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  checkInPelaEquipe: vi.fn(),
  desfazerChegada: vi.fn(),
  listScheduleBlocks: () => Promise.resolve([]),
}));
vi.mock("@/lib/barber-notifications.functions", () => ({ sendPostServiceSurvey: vi.fn() }));
vi.mock("@/lib/financeiro/consumption.functions", () => ({ setAppointmentStatusServer: vi.fn() }));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  recordNoShow: vi.fn(),
  previaDaFalta: vi.fn(),
  faltasSemRegistro: () => Promise.resolve({ ok: true, faltas: [], truncado: false }),
  desfazerFalta: vi.fn(),
  JANELA_FALTAS_SEM_REGISTRO_DIAS: 60,
  applyCancellationPolicy: vi.fn(),
}));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve(null),
}));
vi.mock("@/lib/financeiro/abrir-comanda", () => ({ abrirComandaDoAtendimento: vi.fn() }));
vi.mock("@/lib/google/google-calendar.functions", () => ({ syncAppointmentToGoogle: vi.fn() }));
vi.mock("@/lib/availability.functions", () => ({ getRescheduleAvailability: vi.fn() }));
vi.mock("@/components/agenda/agenda-side-panel", () => ({ AgendaSidePanel: () => null }));
vi.mock("@/components/agenda/blocks-panel", () => ({ BlocksPanel: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({ QuickBookingDialog: () => null }));
// o servidor de verdade: só a loja pedida, no período pedido
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const leitura: { loja?: string; id?: string; colunas: string[] } = { colunas: [] };
      let de = "";
      let ate = "~";
      const q: Record<string, unknown> = {};
      for (const m of ["select", "neq", "gt", "lt", "in", "is", "not", "or", "order", "limit"])
        q[m] = () => q;
      q.eq = (c: string, v: string) => {
        leitura.colunas.push(c);
        if (c === "shop_id") leitura.loja = v;
        if (c === "id") leitura.id = v;
        return q;
      };
      q.gte = (_c: string, v: string) => ((de = v), q);
      q.lte = (_c: string, v: string) => ((ate = v), q);
      q.maybeSingle = () =>
        Promise.resolve({
          data:
            tabela === "appointments"
              ? (BANCO.find((a) => a.id === leitura.id && a.shop_id === leitura.loja) ?? null)
              : null,
          error: null,
        });
      q.single = () => Promise.resolve({ data: null, error: null });
      q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => {
        if (tabela === "appointments") mocks.leituras.push(leitura);
        const data =
          tabela === "appointments"
            ? BANCO.filter(
                (a) => a.shop_id === leitura.loja && a.starts_at >= de && a.starts_at <= ate,
              )
            : tabela === "professionals"
              ? [{ id: "prof-1", name: "Bia" }]
              : [];
        return Promise.resolve({ data, error: null }).then(ok, erro);
      };
      return q;
    },
    rpc: () => Promise.resolve({ data: [], error: null }),
  },
}));

await import("@/routes/_authenticated/admin/agenda");

const MANAUS = { id: "loja-m", name: "Loja de Manaus", timezone: "America/Manaus" };
const campoData = () => document.querySelector<HTMLInputElement>("#agenda-data")!;
const destacado = () => document.querySelector<HTMLElement>("[data-destacado]");
function abrir(busca: Record<string, unknown>) {
  // como o roteador: a tela só vê o que o validateSearch deixou passar
  mocks.busca = mocks.validar!(busca) as Busca;
  const Tela = mocks.componente!;
  return { Tela, ...render(<Tela />) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T03:30:00.000Z") });
  mocks.loja = MANAUS;
  mocks.celular = false;
  mocks.leituras = [];
  // o endereço é limpo: a busca some, como na navegação de verdade
  mocks.navegar.mockReset().mockImplementation(() => {
    mocks.busca = {};
  });
  mocks.avisos.mockReset();
  mocks.rolar.mockReset();
  Element.prototype.scrollIntoView = mocks.rolar;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Agenda aberta pelo link de um atendimento", () => {
  it("abre no dia, destaca o horário, põe o foco nele e limpa o endereço", async () => {
    abrir({ dia: "2026-12-25", atendimento: DA_LOJA });
    await waitFor(() => expect(destacado()?.dataset.atendimento).toBe(DA_LOJA));
    expect(campoData().value).toBe("2026-12-25");
    await waitFor(() => expect(document.activeElement).toBe(destacado()));
    expect(mocks.rolar).toHaveBeenCalledTimes(1);
    expect(mocks.navegar).toHaveBeenCalledWith({ to: "/admin/agenda", search: {}, replace: true });
  });

  it("no celular, destaca na Lista do dia", async () => {
    mocks.celular = true;
    abrir({ dia: "2026-12-25", atendimento: DA_LOJA });
    await waitFor(() => expect(destacado()?.dataset.testid).toBe("agenda-lista-appt"));
  });

  it("a loja chega depois: vale o dia do link, não o hoje de Manaus (24/12)", async () => {
    mocks.loja = null;
    const { Tela, rerender } = abrir({ dia: "2026-12-25", atendimento: DA_LOJA });
    mocks.loja = MANAUS;
    await act(async () => rerender(<Tela />));
    await waitFor(() => expect(destacado()).toBeTruthy());
    expect(campoData().value).toBe("2026-12-25");
  });

  it.each([
    [{ dia: "2026-13-45", atendimento: DA_LOJA }, {}],
    [{ dia: "25/12/2026", atendimento: DA_LOJA }, {}],
    [{ atendimento: DA_LOJA }, {}],
    [{ dia: "2026-12-25", atendimento: '"] *' }, { dia: "2026-12-25" }],
  ])("valor inválido é ignorado: %j", async (busca, sobra) => {
    expect(mocks.validar!(busca)).toEqual(sobra);
    abrir(busca);
    await screen.findByText("Bia");
    await waitFor(() =>
      expect(campoData().value).toBe("dia" in sobra ? "2026-12-25" : "2026-12-24"),
    );
    expect(destacado()).toBeNull();
    expect(mocks.avisos).not.toHaveBeenCalled();
  });

  it("de outra loja, sem acesso ou inexistente: a mesma tela, sem abrir nem dizer que existe", async () => {
    const telas: string[] = [];
    for (const id of [DE_OUTRA, "33333333-3333-4333-8333-333333333333"]) {
      const { container } = abrir({ dia: "2026-12-25", atendimento: id });
      await screen.findByText("Ana");
      expect(destacado()).toBeNull();
      expect(screen.queryByText("Zeca")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      telas.push(container.textContent ?? "");
      cleanup();
    }
    expect(telas[0]).toBe(telas[1]);
    expect(mocks.avisos).not.toHaveBeenCalled();
    // toda leitura é da loja em vigor, e nenhuma procura pelo id do link
    expect(mocks.leituras.every((l) => l.loja === "loja-m" && !l.colunas.includes("id"))).toBe(
      true,
    );
  });

  it("aviso do aparelho: abre no dia em que o horário está agora e diz que foi remarcado", async () => {
    abrir({ aviso: `${DA_LOJA}_${Date.parse("2026-12-24T14:00:00Z") / 1000}` });
    await waitFor(() => expect(destacado()?.dataset.atendimento).toBe(DA_LOJA));
    expect(campoData().value).toBe("2026-12-25");
    expect(screen.getByText(/foi remarcado para 25\/12\/2026 às 10:00/)).toBeTruthy();
  });

  it("ATAQUE: aviso com o horário de outra loja dá na mesma frase de um que não existe", async () => {
    abrir({ aviso: `${DE_OUTRA}_1798207200` });
    expect(await screen.findByText("O horário deste aviso não está nesta agenda.")).toBeTruthy();
    expect(screen.queryByText("Zeca")).toBeNull();
    expect(destacado()).toBeNull();
  });

  it("trocar de loja tira o destaque", async () => {
    const { Tela, rerender } = abrir({ dia: "2026-12-25", atendimento: DA_LOJA });
    await waitFor(() => expect(destacado()).toBeTruthy());
    mocks.loja = { ...MANAUS, id: "loja-x" };
    await act(async () => rerender(<Tela />));
    await screen.findByText("Zeca");
    expect(destacado()).toBeNull();
  });
});
