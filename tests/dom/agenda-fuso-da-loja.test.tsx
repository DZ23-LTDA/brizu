/**
 * A tela da Agenda no fuso da LOJA (F2.1 do fuso por estabelecimento): o "hoje", o que ela lê do
 * banco, o arraste e as horas escritas seguem shops.timezone. Agora: 23:30 de 24/12 em Manaus,
 * que em Brasília já é 00:30 de 25/12.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Props = Record<string, unknown>;
const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: null as null | { id: string; name: string; timezone: string },
  rpc: vi.fn(),
  leituras: [] as Array<{ de?: string; ate?: string }>,
  colunas: [] as string[],
  props: {} as Record<string, Record<string, unknown>>,
}));

const ATENDIMENTO = {
  id: "ag-1",
  starts_at: "2026-12-24T20:00:00.000Z", // 16:00 em Manaus
  ends_at: "2026-12-24T20:30:00.000Z",
  status: "confirmed",
  price: 80,
  professional_id: "prof-1",
  professional: { name: "Bia" },
  service: { id: "svc-1", name: "Corte" },
  client: { id: "cli-1", name: "Ana", phone: "11999999999" },
};
const BLOQUEIO = {
  id: "b1",
  professional_id: "prof-1",
  starts_at: "2026-12-25T03:00:00.000Z", // 23:00 de 24/12 em Manaus
  ends_at: "2026-12-25T03:30:00.000Z",
  title: "Curso",
};

const FERIAS = {
  id: "b2",
  professional_id: "prof-2",
  starts_at: "2026-12-20T04:00:00.000Z", // meia-noite de 20/12 em Manaus
  ends_at: "2026-12-28T04:00:00.000Z",
  title: "Férias",
};

// o quadro de ausências tem funções de servidor próprias; fora desta prova
vi.mock("@/components/agenda/ausencias", () => ({ Ausencias: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/components/lgpd/pedido-no-balcao", () => ({ PedidoNoBalcao: () => null }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja?.id ?? null, loading: false }),
}));
vi.mock("@/hooks/use-gerencia-da-loja", () => ({ useGerenciaDaLoja: () => true }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/entitlements", () => ({
  fetchEntitlements: () => Promise.resolve(null),
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  checkInPelaEquipe: vi.fn(),
  desfazerChegada: vi.fn(),
  listScheduleBlocks: () => Promise.resolve([FERIAS, BLOQUEIO]),
}));
vi.mock("@/lib/barber-notifications.functions", () => ({
  sendPostServiceSurvey: () => Promise.resolve({}),
}));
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
vi.mock("@/lib/google/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve({}),
}));
vi.mock("@/lib/availability.functions", () => ({ getRescheduleAvailability: vi.fn() }));
vi.mock("@/components/agenda/pagamento-do-agendamento", () => ({
  PagamentoDoAgendamento: () => null,
}));
// as peças têm teste próprio (agenda-pecas-fuso e agenda-semana-fuso); aqui, o que a tela lhes dá
vi.mock("@/components/agenda/timeline-day", () => ({
  TimelineDay: (p: Props) => {
    mocks.props.dia = p;
    return (
      <>
        <button onClick={() => (p.onApptClick as (id: string) => void)("ag-1")}>abrir Ana</button>
        <button
          onClick={() =>
            (p.onApptMove as (id: string, prof: string, hora: string) => void)(
              "ag-1",
              "prof-2",
              "17:00",
            )
          }
        >
          mover Ana
        </button>
      </>
    );
  },
}));
vi.mock("@/components/agenda/week-view", () => ({
  WeekView: (p: Props) => {
    mocks.props.semana = p;
    return null;
  },
}));
vi.mock("@/components/agenda/month-view", () => ({
  MonthView: (p: Props) => {
    mocks.props.mes = p;
    return null;
  },
}));
vi.mock("@/components/agenda/blocks-panel", () => ({
  BlocksPanel: (p: Props) => {
    mocks.props.bloqueios = p;
    return null;
  },
}));
vi.mock("@/components/agenda/agenda-side-panel", () => ({
  AgendaSidePanel: (p: Props) => {
    mocks.props.lateral = p;
    return null;
  },
}));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({
  QuickBookingDialog: (p: Props) => {
    mocks.props.novo = p;
    return null;
  },
}));
vi.mock("@/components/agenda/faltas-sem-registro", () => ({
  FaltasSemRegistro: (p: Props) => {
    mocks.props.faltas = p;
    return null;
  },
}));
vi.mock("@/components/agenda/historico-do-atendimento", () => ({
  HistoricoDoAtendimento: (p: Props) => {
    mocks.props.historico = p;
    return null;
  },
}));
vi.mock("@/components/agenda/retorno-sugerido", () => ({
  RetornoSugerido: (p: Props) => {
    mocks.props.retorno = p;
    return null;
  },
}));
vi.mock("@/components/agenda/remarcar-atendimento", () => ({
  RemarcarAtendimento: (p: Props) => {
    mocks.props[p.trocar ? "trocar" : "remarcar"] = p;
    return null;
  },
}));
/** Como o banco: o id do serviço só volta quando a consulta o pede. */
function soOPedido(linha: typeof ATENDIMENTO, colunas: string) {
  const pediuId = /service:services\([^)]*\bid\b/.test(colunas);
  return pediuId ? linha : { ...linha, service: { name: linha.service.name } };
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const leitura: { de?: string; ate?: string } = {};
      let depoisDoCursor = false;
      let pedidas = "";
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "gt", "lt", "in", "is", "not", "order", "limit"])
        q[m] = () => q;
      q.select = (colunas?: string) => {
        pedidas = colunas ?? "";
        if (tabela === "appointments") mocks.colunas.push(pedidas);
        return q;
      };
      q.gte = (_c: string, v: string) => {
        leitura.de = v;
        return q;
      };
      q.lte = (_c: string, v: string) => {
        leitura.ate = v;
        return q;
      };
      // a página seguinte (cursor) vem vazia: a leitura da Semana e do Mês acaba aqui
      q.or = () => {
        depoisDoCursor = true;
        return q;
      };
      q.maybeSingle = () => Promise.resolve({ data: null, error: null });
      q.single = () => Promise.resolve({ data: null, error: null });
      q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => {
        if (tabela === "appointments" && leitura.de) mocks.leituras.push(leitura);
        const data =
          tabela === "appointments"
            ? depoisDoCursor
              ? []
              : [soOPedido(ATENDIMENTO, pedidas)]
            : tabela === "professionals"
              ? [
                  { id: "prof-1", name: "Bia" },
                  { id: "prof-2", name: "Caio" },
                ]
              : [];
        return Promise.resolve({ data, error: null }).then(ok, erro);
      };
      return q;
    },
    rpc: (nome: string, args: unknown) => mocks.rpc(nome, args),
  },
}));

await import("@/routes/_authenticated/admin/agenda");

const MANAUS = { id: "loja-m", name: "Loja de Manaus", timezone: "America/Manaus" };
const campoData = () => document.querySelector("#agenda-data") as HTMLInputElement;
const leu = (de: string, ate: string) =>
  waitFor(() => expect(mocks.leituras).toContainEqual({ de, ate }));
async function aba(nome: string) {
  const a = await screen.findByRole("tab", { name: nome });
  // o Radix abre a aba no pressionar do mouse
  await act(async () => {
    fireEvent.mouseDown(a, { button: 0 });
    fireEvent.click(a);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T03:30:00.000Z") });
  mocks.loja = MANAUS;
  mocks.leituras = [];
  mocks.colunas = [];
  mocks.props = {};
  // 3661: a agenda junta o telefone pela função de contato (brizu_contatos_das_fichas), que devolve um array
  mocks.rpc
    .mockReset()
    .mockImplementation((nome: string) =>
      Promise.resolve(
        nome === "brizu_contatos_das_fichas"
          ? { data: [{ id: "cli-1", phone: "11999999999", birthday: null }], error: null }
          : { data: { ok: true }, error: null },
      ),
    );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Agenda de uma loja de Manaus, às 23:30 de lá", () => {
  it("abre em 24/12 e lê o dia de meia-noite a meia-noite de Manaus", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByRole("button", { name: "abrir Ana" });
    expect(campoData().value).toBe("2026-12-24");
    expect(screen.getByRole("button", { name: "Hoje" })).toHaveProperty("disabled", true);
    await leu("2026-12-24T04:00:00.000Z", "2026-12-25T03:59:59.999Z");
    // o bloqueio das 23:00 de lá é deste dia
    await waitFor(() => expect(mocks.props.dia.blocks).toEqual([FERIAS, BLOQUEIO]));
  });

  it("férias de vários dias aparecem em todo dia coberto, e o aviso do bloqueio leva ao dia", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByRole("button", { name: "abrir Ana" });
    for (const [dia, esperado] of [
      ["2026-12-20", [FERIAS]],
      ["2026-12-27", [FERIAS]],
      ["2026-12-28", []],
    ] as const) {
      fireEvent.change(campoData(), { target: { value: dia } });
      await waitFor(() => expect(mocks.props.dia.blocks).toEqual(esperado));
    }
    await aba("Bloqueios");
    await waitFor(() => expect(mocks.props.bloqueios).toBeTruthy());
    await act(async () => (mocks.props.bloqueios!.onVerDia as (d: string) => void)("2026-12-22"));
    expect(campoData().value).toBe("2026-12-22");
    await screen.findByRole("button", { name: "abrir Ana" });
  });

  it("a loja chega depois: o hoje de Brasília vira o de Manaus; o dia escolhido à mão fica", async () => {
    mocks.loja = null;
    const Tela = mocks.componente!;
    const { rerender } = render(<Tela />);
    expect(campoData().value).toBe("2026-12-25");
    mocks.loja = MANAUS;
    await act(async () => rerender(<Tela />));
    expect(campoData().value).toBe("2026-12-24");

    fireEvent.change(campoData(), { target: { value: "2026-12-10" } });
    mocks.loja = { ...MANAUS, id: "loja-b", timezone: "America/Sao_Paulo" };
    await act(async () => rerender(<Tela />));
    expect(campoData().value).toBe("2026-12-10");
    fireEvent.click(screen.getByRole("button", { name: "Hoje" }));
    expect(campoData().value).toBe("2026-12-25");
  });

  it("soltar às 17:00 grava 17:00 no relógio de Manaus", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "mover Ana" }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith("brizu_mover_atendimento", expect.anything()),
    );
    const pedido = mocks.rpc.mock.calls.find((c) => c[0] === "brizu_mover_atendimento")![1];
    expect(Object.values(pedido as object)).toContain("2026-12-24T21:00:00.000Z");
  });

  it("marcar retorno abre o dia de volta com o mesmo cliente, serviço, profissional e hora de lá", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "abrir Ana" }));
    await screen.findByRole("dialog", { name: "Detalhes do atendimento" });
    // sem o id do serviço, o "Marcar retorno" não aparece
    expect(mocks.colunas.some((c) => /service:services\([^)]*\bid\b/.test(c))).toBe(true);
    act(() => (mocks.props.retorno.onMarcar as (dia: string) => void)("2027-01-16"));
    expect(mocks.props.novo).toMatchObject({
      open: true,
      date: "2027-01-16",
      professionalId: "prof-1",
      startTime: "16:00",
      retorno: { loja: "loja-m", cliente: { id: "cli-1", name: "Ana" }, servicoId: "svc-1" },
    });
    expect(campoData().value).toBe("2027-01-16");
    expect(screen.queryByRole("dialog", { name: "Detalhes do atendimento" })).toBeNull();
  });

  it("Semana e Mês leem o período de Manaus", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByRole("button", { name: "abrir Ana" });
    await aba("Semana");
    await leu("2026-12-20T04:00:00.000Z", "2026-12-27T03:59:59.999Z");
    await aba("Mês");
    await leu("2026-12-01T04:00:00.000Z", "2027-01-01T03:59:59.999Z");
  });

  it("o detalhe e o quadro por situação mostram a hora de Manaus", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByRole("button", { name: "abrir Ana" }));
    const detalhe = await screen.findByRole("dialog", { name: "Detalhes do atendimento" });
    expect(within(detalhe).getByText(/16:00 às 16:30/)).toBeTruthy();
    expect(mocks.props.remarcar.descricao).toBe("Ana às 16:00 (Corte)");
    within(detalhe).getByRole("button", { name: "Abrir comanda de Ana às 16:00" });
    cleanup();
    render(<Tela />);
    await screen.findByRole("button", { name: "abrir Ana" });
    await aba("Por situação");
    expect(await screen.findByRole("group", { name: /^16:00, Ana/ })).toBeTruthy();
  });

  it("todas as peças recebem o fuso da loja", async () => {
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByRole("button", { name: "abrir Ana" });
    await aba("Semana");
    await waitFor(() => expect(mocks.props.semana).toBeTruthy());
    await aba("Mês");
    await waitFor(() => expect(mocks.props.mes).toBeTruthy());
    await aba("Bloqueios");
    await waitFor(() => expect(mocks.props.bloqueios).toBeTruthy());
    // o detalhe por último: aberto, ele esconde as abas do leitor de tela
    await aba("Dia");
    fireEvent.click(await screen.findByRole("button", { name: "abrir Ana" }));
    await screen.findByRole("dialog", { name: "Detalhes do atendimento" });
    const recebidos = Object.fromEntries(
      Object.entries(mocks.props).map(([peca, p]) => [peca, p.fuso]),
    );
    expect(recebidos).toEqual(
      Object.fromEntries(
        [
          "dia",
          "lateral",
          "novo",
          "faltas",
          "historico",
          "remarcar",
          "trocar",
          "semana",
          "mes",
          "bloqueios",
        ].map((peca) => [peca, "America/Manaus"]),
      ),
    );
  });
});
