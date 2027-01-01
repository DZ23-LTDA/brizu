import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createContext, useContext, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Agenda (F26, alinhada à 20261124002370): o "Novo" do topo e a célula da Semana
// recusavam dia fechado, fora do expediente e loja sem horário antes de abrir o
// diálogo, enquanto o Dia, o arrastar e o mover passavam pelo aviso com a
// confirmação da equipe. Agora todo ponto de entrada abre o mesmo diálogo e quem
// decide é o banco; a única recusa da tela é de calendário (o dia de hoje acabou).

const FECHADO = {
  closed: true,
  opens_at: null,
  closes_at: null,
  break_start: null,
  break_end: null,
};
const ABERTO = {
  closed: false,
  opens_at: "08:00:00",
  closes_at: "12:00:00",
  break_start: null,
  break_end: null,
};
const RECUSAS = [
  "A loja não abre neste dia. Escolha outro dia para agendar.",
  "O expediente de hoje já acabou. Escolha outro dia para agendar.",
];

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  expediente: [] as Array<Record<string, unknown>>,
  horaDaCelula: "10:00",
  toastInfo: vi.fn(),
  busca: {} as { phone?: string; aba?: "bloqueios" },
  navegar: vi.fn(),
  // Portão das leituras de agendamentos: com ele fechado a leitura só responde quando o teste soltar. Assim a ordem dos fatos
  // é a do teste, não a da velocidade da máquina. `leituras` guarda o que ficou preso para o teste esperar a entrega.
  portao: null as null | Promise<void>,
  leituras: [] as Array<Promise<unknown>>,
}));

// o quadro de ausências tem funções de servidor próprias; fora desta prova
vi.mock("@/components/agenda/ausencias", () => ({ Ausencias: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => mocks.busca };
  },
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  useNavigate: () => mocks.navegar,
}));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve({ ok: true, pago: null }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/components/lgpd/pedido-no-balcao", () => ({ PedidoNoBalcao: () => null }));
const LOJA = vi.hoisted(() => ({ id: "loja-a", name: "Loja A" }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: LOJA, shopId: LOJA.id, loading: false }),
}));
// a dona/gerência: os desfazer da Agenda aparecem (a recepção não os vê)
vi.mock("@/hooks/use-gerencia-da-loja", () => ({ useGerenciaDaLoja: () => true }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: mocks.toastInfo, warning: vi.fn() },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/entitlements", () => ({
  fetchEntitlements: () => Promise.resolve(null),
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  // o "Chegou" do detalhe (useRegistrarChegada) importa isto junto com a Agenda
  checkInPelaEquipe: () => Promise.resolve({ ok: true, ja_feito: false }),
  listScheduleBlocks: () => Promise.resolve([]),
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
// abas controladas de verdade (o Radix não troca aba por clique no jsdom)
vi.mock("@/components/ui/tabs", () => {
  const Ctx = createContext<{ value: string; set: (v: string) => void }>({
    value: "",
    set: () => {},
  });
  return {
    Tabs: ({
      value,
      onValueChange,
      children,
    }: {
      value: string;
      onValueChange: (v: string) => void;
      children: ReactNode;
    }) => <Ctx.Provider value={{ value, set: onValueChange }}>{children}</Ctx.Provider>,
    TabsList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    TabsTrigger: ({ value, children }: { value: string; children: ReactNode }) => {
      const c = useContext(Ctx);
      return (
        <button type="button" onClick={() => c.set(value)}>
          aba {children}
        </button>
      );
    },
    TabsContent: ({ value, children }: { value: string; children: ReactNode }) => {
      const c = useContext(Ctx);
      return c.value === value ? <div>{children}</div> : null;
    },
  };
});
vi.mock("@/components/agenda/timeline-day", () => ({
  TimelineDay: () => <div>grade do dia</div>,
}));
// a célula da Semana: um botão que chama onSlotClick numa quarta-feira
vi.mock("@/components/agenda/week-view", () => ({
  WeekView: ({ onSlotClick }: { onSlotClick: (dia: string, hora: string) => void }) => (
    <button type="button" onClick={() => onSlotClick("2026-12-16", mocks.horaDaCelula)}>
      célula da semana
    </button>
  ),
}));
vi.mock("@/components/agenda/month-view", () => ({ MonthView: () => null }));
vi.mock("@/components/agenda/blocks-panel", () => ({ BlocksPanel: () => <p>bloqueios</p> }));
vi.mock("@/components/agenda/agenda-side-panel", () => ({ AgendaSidePanel: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({
  QuickBookingDialog: ({
    open,
    startTime,
    telefoneInicial,
  }: {
    open: boolean;
    startTime: string;
    telefoneInicial?: string | null;
  }) =>
    open ? (
      <div role="dialog">
        Novo agendamento às {startTime}
        {telefoneInicial ? ` para ${telefoneInicial}` : ""}
      </div>
    ) : null,
}));
vi.mock("@/components/agenda/pagamento-do-agendamento", () => ({
  PagamentoDoAgendamento: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const resposta = () => {
        if (tabela === "professionals")
          return { data: [{ id: "prof-1", name: "Bia" }], error: null };
        if (tabela === "business_hours") return { data: mocks.expediente, error: null };
        return { data: [], error: null };
      };
      const q: Record<string, unknown> = {};
      for (const m of [
        "select",
        "eq",
        "neq",
        "lt",
        "gt",
        "gte",
        "lte",
        "in",
        "is",
        "not",
        "or",
        "order",
        "limit",
      ]) {
        q[m] = () => q;
      }
      q.maybeSingle = () => Promise.resolve({ data: null, error: null });
      q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => {
        const esperar =
          tabela === "appointments" && mocks.portao ? mocks.portao : Promise.resolve();
        const entrega = esperar.then(() => resposta()).then(ok, erro);
        // TODA leitura de agendamentos fica na lista (presa ou não): o teste espera todas serem entregues
        if (tabela === "appointments") mocks.leituras.push(entrega);
        return entrega;
      };
      return q;
    },
    rpc: () => Promise.resolve({ data: [], error: null }),
  },
}));

await import("@/routes/_authenticated/admin/agenda");

beforeEach(() => {
  mocks.expediente = [];
  mocks.horaDaCelula = "10:00";
  mocks.toastInfo.mockReset();
  mocks.navegar.mockReset();
  mocks.busca = {};
  mocks.portao = null;
  mocks.leituras = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Os 7 dias: só a quarta (weekday 3) aberta das 08:00 às 12:00, ou nenhum. */
function semana(quartaAberta: boolean) {
  return Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    ...(quartaAberta && weekday === 3 ? ABERTO : FECHADO),
  }));
}

async function abrir() {
  const Tela = mocks.componente!;
  render(<Tela />);
  await screen.findByText("grade do dia");
}

async function irParaODia(dia: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: dia } });
  });
}

async function clicar(nome: string) {
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: nome }));
  });
}

function semRecusa() {
  for (const r of RECUSAS) expect(mocks.toastInfo).not.toHaveBeenCalledWith(r);
}

describe("Agenda: todo ponto de entrada abre o diálogo; o banco decide", () => {
  it("Novo na loja sem nenhum dia aberto", async () => {
    mocks.expediente = semana(false);
    await abrir();
    await irParaODia("2026-12-16");
    await clicar("Novo");
    expect(screen.getByRole("dialog")).toBeTruthy();
    semRecusa();
  });

  it("Novo abre no primeiro horário livre do expediente: a abertura exata, não a hora cheia (PH-15)", async () => {
    // quarta (2026-12-16) abre às 08:30: antes caía em 08:00, antes da abertura
    mocks.expediente = semana(false).map((d) =>
      d.weekday === 3 ? { ...d, ...ABERTO, opens_at: "08:30:00" } : d,
    );
    await abrir();
    await irParaODia("2026-12-16");
    await clicar("Novo");
    expect(screen.getByRole("dialog").textContent).toContain("Novo agendamento às 08:30");
  });

  it("Novo pula o intervalo quando a abertura cai nele (PH-15)", async () => {
    mocks.expediente = semana(false).map((d) =>
      d.weekday === 3
        ? {
            ...d,
            ...ABERTO,
            opens_at: "12:00:00",
            closes_at: "18:00:00",
            break_start: "12:00:00",
            break_end: "13:00:00",
          }
        : d,
    );
    await abrir();
    await irParaODia("2026-12-16");
    await clicar("Novo");
    expect(screen.getByRole("dialog").textContent).toContain("Novo agendamento às 13:00");
  });

  it("Novo em dia fechado de uma loja com expediente (2026-12-17 é quinta)", async () => {
    mocks.expediente = semana(true);
    await abrir();
    await irParaODia("2026-12-17");
    await clicar("Novo");
    expect(screen.getByRole("dialog")).toBeTruthy();
    semRecusa();
  });

  it("Semana: célula em dia fechado de uma loja com expediente", async () => {
    // a célula do mock é numa quarta: aqui a quarta é fechada e a quinta abre
    mocks.expediente = semana(false).map((d) => (d.weekday === 4 ? { ...d, ...ABERTO } : d));
    await abrir();
    await clicar("aba Semana");
    await clicar("célula da semana");
    expect(screen.getByRole("dialog").textContent).toContain("10:00");
    semRecusa();
  });

  it("Semana: célula fora do horário do dia (quarta abre das 08:00 às 12:00, célula às 15:00)", async () => {
    mocks.expediente = semana(true);
    mocks.horaDaCelula = "15:00";
    await abrir();
    await clicar("aba Semana");
    await clicar("célula da semana");
    expect(screen.getByRole("dialog").textContent).toContain("15:00");
    expect(mocks.toastInfo).not.toHaveBeenCalledWith(expect.stringMatching(/fora do horário/i));
  });

  it("Novo hoje, depois do expediente: abre no próximo quarto de hora (o encaixe se confirma)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2026-12-16 21:05 em São Paulo (UTC-3)
    vi.setSystemTime(new Date("2026-12-17T00:05:00Z"));
    mocks.expediente = semana(true);
    await abrir();
    await clicar("Novo");
    expect(screen.getByRole("dialog").textContent).toContain("21:15");
    semRecusa();
  });

  it("a única recusa: não há mais horário hoje (23:50)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2026-12-16 23:50 em São Paulo
    vi.setSystemTime(new Date("2026-12-17T02:50:00Z"));
    mocks.expediente = semana(true);
    await abrir();
    await clicar("Novo");
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Não há mais horário hoje. Escolha outro dia para agendar.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Agenda aberta por um atalho de outra tela (?phone e ?aba)", () => {
  // O "hoje" da Agenda é o da LOJA e a tela decide pelo horário (hoje já acabou perto da meia-noite): sem
  // relógio fixo estes casos dependiam da hora de rodar e caíam entre 23:45 e 24:00 em São Paulo.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T15:00:00-03:00")); // quarta, 15:00 na loja
  });

  it("o 'Agendar' do alerta humano abre o novo agendamento com o telefone e o tira do endereço", async () => {
    mocks.busca = { phone: "5511999998888" };
    mocks.expediente = semana(true);
    await abrir();
    expect((await screen.findByRole("dialog")).textContent).toContain("para 5511999998888");
    expect(mocks.navegar).toHaveBeenCalledWith({
      to: "/admin/agenda",
      search: {},
      replace: true,
    });
  });

  it("o telefone do alerta não sobra para o agendamento aberto depois", async () => {
    mocks.busca = { phone: "5511999998888" };
    mocks.expediente = semana(true);
    await abrir();
    expect((await screen.findByRole("dialog")).textContent).toContain("para 5511999998888");
    mocks.busca = {};
    await clicar("aba Semana");
    await clicar("célula da semana");
    expect(screen.getByRole("dialog").textContent).not.toContain("para ");
  });

  it("o telefone do alerta às 23:47, com o dia de hoje acabado, abre o agendamento para AMANHÃ com o telefone", async () => {
    vi.setSystemTime(new Date("2026-12-16T23:47:00-03:00")); // 02:47 UTC do dia seguinte
    mocks.busca = { phone: "5511999998888" };
    mocks.expediente = semana(true);
    await abrir();
    expect((await screen.findByRole("dialog")).textContent).toContain("para 5511999998888");
    // quinta (amanhã) é dia FECHADO nesta loja e mesmo assim abre: o banco decide, como em todo ponto de entrada
    // o diálogo abre uma vez só (o atalho é consumido) e o telefone sai do endereço
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(mocks.navegar).toHaveBeenCalledTimes(1);
    // a pessoa foi avisada e o dia da tela virou amanhã (quinta, 2026-12-17)
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      "Hoje já acabou. Abrindo o agendamento para amanhã.",
    );
    expect((screen.getByLabelText("Data") as HTMLInputElement).value).toBe("2026-12-17");
    // e a recusa seca de hoje não aparece para quem veio de um alerta
    expect(mocks.toastInfo).not.toHaveBeenCalledWith(
      "Não há mais horário hoje. Escolha outro dia para agendar.",
    );
  });

  it("levado para amanhã, o atalho some se a pessoa trocar de dia antes da leitura (não abre depois, fora de hora)", async () => {
    vi.setSystemTime(new Date("2026-12-16T23:47:00-03:00"));
    mocks.busca = { phone: "5511999998888" };
    mocks.expediente = semana(true);
    // Fecha o portão no instante em que a tela avisa que levou o atalho para amanhã (antes de ler o dia de amanhã):
    // a leitura de amanhã fica PRESA até o teste soltar, então a troca de dia acontece sempre antes dela, em qualquer
    // máquina. Antes o teste torcia para a leitura demorar mais que a troca (50 ms de espera) e falhava com o PC lento.
    let soltar!: () => void;
    mocks.toastInfo.mockImplementation((msg: string) => {
      if (msg === "Hoje já acabou. Abrindo o agendamento para amanhã." && !mocks.portao) {
        mocks.portao = new Promise<void>((resolve) => {
          soltar = resolve;
        });
      }
    });
    await abrir();
    await vi.waitFor(() => expect(mocks.portao).not.toBeNull());
    await irParaODia("2026-12-20");
    // agora a leitura de amanhã (e a do dia novo) respondem, e o teste espera TODAS serem entregues e as telas atualizarem
    await act(async () => {
      soltar();
      mocks.portao = null;
      await Promise.allSettled(mocks.leituras);
    });
    await act(async () => {});
    // o dia de amanhã ficou para trás: o diálogo do atalho não abre depois, fora de hora
    expect(screen.queryByText(/para 5511999998888/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByLabelText("Data") as HTMLInputElement).value).toBe("2026-12-20");
    // e voltar ao dia de amanhã também NÃO ressuscita o atalho: ele vale uma vez e foi descartado na troca de dia (sem a
    // guarda da tela, o atalho pendente abriria aqui, ao reler amanhã, minutos depois do que a pessoa pediu)
    await irParaODia("2026-12-17");
    await act(async () => {
      await Promise.allSettled(mocks.leituras);
    });
    await act(async () => {});
    expect((screen.getByLabelText("Data") as HTMLInputElement).value).toBe("2026-12-17");
    expect(screen.queryByText(/para 5511999998888/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sem telefone no endereço, nada abre sozinho", async () => {
    mocks.expediente = semana(true);
    await abrir();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.navegar).not.toHaveBeenCalled();
  });

  it("?aba=bloqueios abre direto na aba Bloqueios", async () => {
    mocks.busca = { aba: "bloqueios" };
    const Tela = mocks.componente!;
    render(<Tela />);
    expect(await screen.findByText("bloqueios")).toBeTruthy();
  });
});
