import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hojeNaLoja, instanteNaLoja } from "@/lib/shop-clock";

// Agenda no celular (A2): abre na Lista do dia (cartões por horário), com seletor de
// profissional; a Semana vira lista agrupada por dia; o Dia mostra uma coluna por vez.
// No desktop nada disso aparece. As grades (Dia e Semana) são dublês: a lista é a de verdade.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: { id: "loja-a", timezone: "America/Sao_Paulo", name: "Loja A" },
  status: vi.fn(),
  registrar: vi.fn(),
  previa: vi.fn(),
  toastErro: vi.fn(),
  toastOk: vi.fn(),
  toastAviso: vi.fn(),
  rpc: vi.fn(),
  updates: 0,
}));

// "Hoje às 15h" no relógio da LOJA, como o produto (hojeNaLoja/diaNaLoja), e não no
// fuso do processo: com TZ=UTC entre 21h e 24h de Brasília, new Date().setHours(15)
// caía no dia SEGUINTE da loja e a Semana mostrava "hoje" sem atendimentos.
function hojeAsQuinzeNaLoja() {
  const inicio = instanteNaLoja(
    hojeNaLoja(new Date(), "America/Sao_Paulo"),
    "15:00",
    "America/Sao_Paulo",
  );
  return { inicio, fim: new Date(inicio.getTime() + 30 * 60000) };
}
const { inicio, fim } = hojeAsQuinzeNaLoja();
const PROFISSIONAIS = [
  { id: "prof-1", name: "Bia", active: true },
  { id: "prof-2", name: "Caio", active: true },
];
const AGENDAMENTO = {
  id: "ag-1",
  starts_at: inicio.toISOString(),
  ends_at: fim.toISOString(),
  status: "confirmed" as string,
  price: 80,
  professional_id: "prof-1",
  professional: { name: "Bia" },
  service: { name: "Corte" },
  client: { id: "cli-1", name: "Ana", phone: "11999999999" },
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
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: () => Promise.resolve({ ok: true, pago: null }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/components/lgpd/pedido-no-balcao", () => ({ PedidoNoBalcao: () => null }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja.id, loading: false }),
}));
// a dona/gerência: os desfazer da Agenda aparecem (a recepção não os vê)
vi.mock("@/hooks/use-gerencia-da-loja", () => ({ useGerenciaDaLoja: () => true }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastErro,
    success: mocks.toastOk,
    info: vi.fn(),
    warning: mocks.toastAviso,
  },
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
vi.mock("@/lib/financeiro/consumption.functions", () => ({
  setAppointmentStatusServer: (a: unknown) => mocks.status(a),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  recordNoShow: (a: unknown) => mocks.registrar(a),
  previaDaFalta: (a: unknown) => mocks.previa(a),
  faltasSemRegistro: () => Promise.resolve({ ok: true, faltas: [], truncado: false }),
  desfazerFalta: () => Promise.resolve({ ok: true, ja_desfeita: false }),
  JANELA_FALTAS_SEM_REGISTRO_DIAS: 60,
  applyCancellationPolicy: () => Promise.resolve({ amount: 0, percent: 0 }),
}));
// a linha do tempo vira um botão por atendimento (abre o detalhe, como o clique no cartão)
vi.mock("@/components/agenda/timeline-day", () => ({
  TimelineDay: ({
    appointments,
    professionals,
    onApptClick,
    onApptMove,
  }: {
    professionals: Array<{ id: string; name: string }>;
    appointments: Array<{ id: string; client?: { name: string } | null }>;
    onApptClick: (id: string) => void;
    onApptMove: (id: string, profId: string, time: string) => void;
  }) => (
    <div data-testid="grade-do-dia">
      <span data-testid="colunas">{professionals.map((p) => p.name).join(",")}</span>
      {appointments.map((a) => (
        <span key={a.id}>
          <button type="button" onClick={() => onApptClick(a.id)}>
            abrir {a.client?.name}
          </button>
          {/* o arrastar da grade: solta no profissional prof-2 às 16:00 */}
          <button type="button" onClick={() => onApptMove(a.id, "prof-2", "16:00")}>
            mover {a.client?.name}
          </button>
        </span>
      ))}
    </div>
  ),
}));
vi.mock("@/components/agenda/week-view", () => ({
  WeekView: () => <div data-testid="grade-da-semana" />,
}));
vi.mock("@/components/agenda/month-view", () => ({ MonthView: () => null }));
vi.mock("@/components/agenda/blocks-panel", () => ({ BlocksPanel: () => null }));
vi.mock("@/components/agenda/agenda-side-panel", () => ({ AgendaSidePanel: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({ QuickBookingDialog: () => null }));
vi.mock("@/components/agenda/pagamento-do-agendamento", () => ({
  PagamentoDoAgendamento: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      // expediente cadastrado (8h-22h todo dia): o aviso do expediente é o de sempre
      const EXPEDIENTE = Array.from({ length: 7 }, (_, d) => ({
        weekday: d,
        opens_at: "08:00:00",
        closes_at: "22:00:00",
        closed: false,
        break_start: null,
        break_end: null,
      }));
      // página seguinte da leitura em páginas (cursor com .or): vazia, o que termina a leitura
      let depoisDoCursor = false;
      const resposta = () => ({
        data:
          tabela === "appointments"
            ? depoisDoCursor
              ? []
              : [AGENDAMENTO]
            : tabela === "business_hours"
              ? EXPEDIENTE
              : tabela === "professionals"
                ? PROFISSIONAIS
                : [],
        error: null,
      });
      const q: Record<string, unknown> = {};
      for (const m of [
        "select",
        "eq",
        "neq",
        "gte",
        "gt",
        "lt",
        "lte",
        "in",
        "is",
        "not",
        "order",
        "limit",
        "range",
      ]) {
        q[m] = () => q;
      }
      q.or = () => {
        depoisDoCursor = true;
        return q;
      };
      q.update = () => {
        mocks.updates += 1;
        return q;
      };
      q.maybeSingle = () => Promise.resolve({ data: null, error: null });
      q.single = () => Promise.resolve({ data: null, error: null });
      q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
        Promise.resolve(resposta()).then(ok, erro);
      return q;
    },
    rpc: (nome: string, args: unknown) => mocks.rpc(nome, args),
  },
}));

vi.mock("@/lib/availability.functions", () => ({
  getRescheduleAvailability: () =>
    Promise.resolve({
      slots: [
        {
          starts_at: "2099-01-10T14:00:00.000Z",
          ends_at: "2099-01-10T14:30:00.000Z",
          professional_id: "prof-1",
          professional_name: "Bia",
          label: "11:00",
        },
      ],
    }),
}));
vi.mock("@/lib/google-calendar.functions", () => ({
  syncAppointmentToGoogle: () => Promise.resolve({}),
}));

await import("@/routes/_authenticated/admin/agenda");

/** Reposiciona o atendimento em "hoje às 15h" da loja, pelo relógio atual (real ou fixo). */
function atendimentoHoje() {
  const { inicio: i, fim: f } = hojeAsQuinzeNaLoja();
  AGENDAMENTO.starts_at = i.toISOString();
  AGENDAMENTO.ends_at = f.toISOString();
}

beforeEach(() => {
  atendimentoHoje();
  mocks.rpc.mockReset().mockResolvedValue({ data: [], error: null });
  mocks.updates = 0;
  // o banco grava o evento junto com a falta e o servidor devolve o valor gravado
  mocks.status.mockReset().mockResolvedValue({
    ok: true,
    idempotentHit: false,
    falta: { eventId: "evt-1", chargeAmount: 40 },
  });
  mocks.registrar.mockReset().mockResolvedValue({ ok: true, eventId: "evt-1" });
  mocks.previa.mockReset().mockResolvedValue({
    ok: true,
    percent: 50,
    amount: 40,
    precoDoAtendimento: 80,
    jaRegistrada: false,
  });
  mocks.toastErro.mockReset();
  mocks.toastOk.mockReset();
});
afterEach(cleanup);

function simularTela(celular: boolean) {
  vi.stubGlobal("matchMedia", (consulta: string) => ({
    matches: celular && consulta === "(max-width: 767px)",
    media: consulta,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const trocarAba = async (nome: string) => {
  const aba = await screen.findByRole("tab", { name: nome });
  fireEvent.mouseDown(aba, { button: 0 });
  fireEvent.click(aba);
};

describe("Agenda no celular", () => {
  it("abre na Lista do dia, com o atendimento em cartão e o seletor de profissional", async () => {
    AGENDAMENTO.status = "confirmed";
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    const aba = await screen.findByRole("tab", { name: "Lista" });
    expect(aba.getAttribute("data-state")).toBe("active");
    const cartao = await screen.findByTestId("agenda-lista-appt");
    expect(cartao.textContent).toMatch(/Ana.*Corte.*Confirmado/);
    // o nome acessível é o texto do cartão (um aria-label diferente falha no axe)
    expect(cartao.hasAttribute("aria-label")).toBe(false);
    expect(screen.getByLabelText("Profissional")).toBeTruthy();
    // no celular não há arraste: o subtítulo não promete
    expect(screen.queryByText(/arraste/)).toBeNull();
    // a grade de colunas não é a visão aberta
    expect(screen.queryByTestId("grade-do-dia")).toBeNull();
  });

  it("tocar no cartão abre o detalhe do atendimento", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByTestId("agenda-lista-appt"));
    expect(await screen.findByRole("dialog", { name: "Detalhes do atendimento" })).toBeTruthy();
  });

  it("no celular o detalhe sobe como folha inferior, com a ação principal e o ⋯; Esc fecha", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByTestId("agenda-lista-appt"));
    const folha = await screen.findByRole("dialog", { name: "Detalhes do atendimento" });
    // folha colada embaixo, com topo arredondado e rolagem própria (não a caixa centrada)
    expect(folha.className).toContain("bottom-0");
    expect(folha.className).toContain("rounded-t-xl");
    expect(folha.className).toContain("overflow-y-auto");
    expect(folha.className).not.toContain("left-[50%]");
    // a área segura do iPhone entra no preenchimento de baixo
    expect(folha.className).toContain("safe-area-inset-bottom");
    expect(folha.querySelector("[data-acao-principal]")).toBeTruthy();
    expect(within(folha).getByRole("button", { name: /^Mais ações de Ana/ })).toBeTruthy();
    fireEvent.keyDown(folha, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Detalhes do atendimento" })).toBeNull(),
    );
  });

  it("girar o aparelho com o detalhe aberto fecha a folha (a caixa do desktop não herda o foco)", async () => {
    let celular = true;
    const avisar: Array<() => void> = [];
    vi.stubGlobal("matchMedia", (consulta: string) => ({
      get matches() {
        return celular && consulta === "(max-width: 767px)";
      },
      media: consulta,
      addEventListener: (_: string, f: () => void) => avisar.push(f),
      removeEventListener: (_: string, f: () => void) => {
        const i = avisar.indexOf(f);
        if (i >= 0) avisar.splice(i, 1);
      },
    }));
    const Tela = mocks.componente!;
    render(<Tela />);
    fireEvent.click(await screen.findByTestId("agenda-lista-appt"));
    await screen.findByRole("dialog", { name: "Detalhes do atendimento" });
    celular = false;
    act(() => avisar.forEach((f) => f()));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Detalhes do atendimento" })).toBeNull(),
    );
  });

  it("filtrar por outro profissional esconde o atendimento e diz que não há nenhum", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    fireEvent.change(screen.getByLabelText("Profissional"), { target: { value: "prof-2" } });
    expect(screen.queryByTestId("agenda-lista-appt")).toBeNull();
    expect(screen.getByText("Nenhum atendimento neste dia para este profissional.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Profissional"), { target: { value: "" } });
    expect(await screen.findByTestId("agenda-lista-appt")).toBeTruthy();
  });

  it("Semana vira lista por dia (7 dias), sem a grade de colunas", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    await trocarAba("Semana");
    const dias = await screen.findAllByTestId("semana-dia");
    expect(dias).toHaveLength(7);
    expect(screen.queryByTestId("grade-da-semana")).toBeNull();
    // o atendimento de hoje aparece no dia de hoje
    const hoje = dias.find((d) => d.textContent?.includes("hoje"));
    expect(hoje).toBeTruthy();
    expect(within(hoje!).getByTestId("agenda-lista-appt")).toBeTruthy();
  });

  // Bordas do dia em Brasília, com o processo em qualquer fuso (a qa/ roda em UTC):
  // 23:59 de 21/12 (02:59 UTC de 22/12) e 00:01 de 22/12 (03:01 UTC). Só o Date é
  // fixado: os timers reais seguem para o findBy/waitFor.
  it.each([
    ["23:59 de Brasília (já 22/12 em UTC)", "2026-12-22T02:59:00Z", "2026-12-21"],
    ["00:01 de Brasília", "2026-12-22T03:01:00Z", "2026-12-22"],
  ])("Semana: o atendimento de hoje fica no dia de hoje às %s", async (_, agora, dia) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(agora));
      atendimentoHoje();
      simularTela(true);
      const Tela = mocks.componente!;
      render(<Tela />);
      await screen.findByTestId("agenda-lista-appt");
      await trocarAba("Semana");
      const dias = await screen.findAllByTestId("semana-dia");
      const hoje = dias.find((d) => d.textContent?.includes("hoje"));
      expect(hoje?.getAttribute("data-dia")).toBe(dia);
      expect(within(hoje!).getByTestId("agenda-lista-appt")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("o título não repete as abas em uma frase de apoio (a grade sobe na tela de 390 px)", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    expect(screen.getByRole("heading", { level: 1, name: "Agenda" })).toBeTruthy();
    expect(screen.queryByText(/Por dia, por semana/)).toBeNull();
  });

  it("Dia de um profissional sem atendimentos diz de quem é o dia", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    await trocarAba("Dia");
    // o atendimento da fixture é da Bia: o dia do Caio está vazio
    const seletor = await screen.findByLabelText("Profissional");
    expect(screen.queryByText(/Bia não tem atendimentos neste dia/)).toBeNull();
    fireEvent.change(seletor, { target: { value: "prof-2" } });
    expect(screen.getByText(/Caio não tem atendimentos neste dia/)).toBeTruthy();
  });

  it("Dia mostra uma coluna só, a escolhida no seletor", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    await trocarAba("Dia");
    expect((await screen.findByTestId("colunas")).textContent).toBe("Bia");
    // o seletor do Dia mostra a coluna que está na tela (não "Todos")
    expect((screen.getByLabelText("Profissional") as HTMLSelectElement).value).toBe("prof-1");
    fireEvent.change(screen.getByLabelText("Profissional"), { target: { value: "prof-2" } });
    expect(screen.getByTestId("colunas").textContent).toBe("Caio");
  });
});

describe("Agenda no celular: barra fixa e Bloqueios", () => {
  it("a barra fixa junta voltar/avançar dia, a data, Hoje e o profissional; o Novo fica no título", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    const barra = screen.getByTestId("agenda-barra-do-dia");
    const dentro = within(barra);
    const data = dentro.getByLabelText("Data") as HTMLInputElement;
    const hoje = data.value;
    // o filtro de profissional vem logo abaixo da barra e rola com a página
    expect(screen.getByLabelText("Profissional")).toBeTruthy();
    expect(dentro.queryByLabelText("Profissional")).toBeNull();
    expect(dentro.getByRole("button", { name: "Hoje" }).hasAttribute("disabled")).toBe(true);
    // o Novo não está na barra (sobe para a linha do título) e só existe um
    expect(dentro.queryByRole("button", { name: /Novo/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Novo$/ })).toHaveLength(1);
    // só há uma caixa de data (a do cabeçalho antigo saiu)
    expect(screen.getAllByLabelText("Data")).toHaveLength(1);

    fireEvent.click(dentro.getByRole("button", { name: "Próximo dia" }));
    expect(data.value).not.toBe(hoje);
    expect(data.value > hoje).toBe(true);
    expect(dentro.getByRole("button", { name: "Hoje" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(dentro.getByRole("button", { name: "Dia anterior" }));
    expect(data.value).toBe(hoje);
    fireEvent.click(dentro.getByRole("button", { name: "Dia anterior" }));
    expect(data.value < hoje).toBe(true);
    fireEvent.click(dentro.getByRole("button", { name: "Hoje" }));
    expect(data.value).toBe(hoje);
  });

  it("a barra também vale no Dia (com o seletor sem 'Todos') e some na Semana", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    await trocarAba("Dia");
    const seletor = (await screen.findByLabelText("Profissional")) as HTMLSelectElement;
    expect(seletor.value).toBe("prof-1");
    expect(within(seletor).queryByRole("option", { name: "Todos os profissionais" })).toBeNull();
    await trocarAba("Semana");
    expect(screen.queryByTestId("agenda-barra-do-dia")).toBeNull();
  });

  it("Bloqueios saem da fileira de abas e abrem pelo menu ⋯", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    expect(screen.queryByRole("tab", { name: "Bloqueios" })).toBeNull();
    const mais = screen.getByRole("button", { name: "Mais opções da Agenda" });
    // o menu abre pelo teclado (o jsdom não faz o toque do Radix)
    fireEvent.keyDown(mais, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Bloqueios" }));
    const aba = await screen.findByRole("tab", { name: "Bloqueios" });
    expect(aba.getAttribute("data-state")).toBe("active");
    // com os Bloqueios abertos a barra do dia sai; o ⋯ continua montado, para o foco do
    // teclado ter para onde voltar quando o menu fecha
    expect(screen.queryByTestId("agenda-barra-do-dia")).toBeNull();
    expect(screen.getByRole("button", { name: "Mais opções da Agenda" })).toBe(mais);
    await waitFor(() => expect(document.activeElement).toBe(mais));
  });
});

describe("Agenda no celular: menu ⋯ e barra fixa (acessibilidade)", () => {
  it("o menu abre com Enter, fecha com Esc e o foco volta ao ⋯", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    const mais = screen.getByRole("button", { name: "Mais opções da Agenda" });
    mais.focus();
    fireEvent.keyDown(mais, { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Bloqueios" });
    expect(item.getAttribute("aria-current")).toBeNull();
    fireEvent.keyDown(item, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Bloqueios" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(mais));
    // a aba não mudou
    expect(screen.queryByRole("tab", { name: "Bloqueios" })).toBeNull();
  });

  it("com Bloqueios abertos, o item do menu também aparece como o atual", async () => {
    simularTela(true);
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    const mais = screen.getByRole("button", { name: "Mais opções da Agenda" });
    fireEvent.keyDown(mais, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Bloqueios" }));
    await screen.findByRole("tab", { name: "Bloqueios" });
    fireEvent.keyDown(mais, { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Bloqueios" });
    expect(item.getAttribute("aria-current")).toBe("true");
  });

  it("a barra publica a altura real, acompanha o redimensionamento e solta o observador ao sair", async () => {
    let altura = 61;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === "agenda-barra-do-dia" ? altura : 0;
    });
    const observados: Element[] = [];
    const observadores: Array<{ avisar: () => void; desconectou: boolean }> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        registro = { avisar: () => {}, desconectou: false };
        constructor(retorno: () => void) {
          this.registro.avisar = retorno;
          observadores.push(this.registro);
        }
        observe(alvo: Element) {
          observados.push(alvo);
        }
        disconnect() {
          this.registro.desconectou = true;
        }
      },
    );
    simularTela(true);
    const Tela = mocks.componente!;
    const { unmount } = render(<Tela />);
    await screen.findByTestId("agenda-barra-do-dia");
    const lerVariavel = () =>
      document.documentElement.style.getPropertyValue("--altura-barra-do-dia");
    expect(lerVariavel()).toBe("61px");
    // observa a barra do dia, não outro elemento
    expect(observados).toContain(screen.getByTestId("agenda-barra-do-dia"));
    // a barra mudou de altura (rotação, fonte maior): a variável acompanha
    altura = 88;
    act(() => observadores.forEach((o) => o.avisar()));
    expect(lerVariavel()).toBe("88px");
    unmount();
    expect(lerVariavel()).toBe("");
    expect(observadores.length).toBeGreaterThan(0);
    expect(observadores.every((o) => o.desconectou)).toBe(true);
  });
});

describe("Agenda ao mudar de tamanho", () => {
  it("tela que cresce com a Lista aberta volta para o Dia (a aba Lista some)", async () => {
    let celular = true;
    const ouvintes = new Set<() => void>();
    vi.stubGlobal("matchMedia", (consulta: string) => ({
      get matches() {
        return celular && consulta === "(max-width: 767px)";
      },
      media: consulta,
      addEventListener: (_: string, f: () => void) => ouvintes.add(f),
      removeEventListener: (_: string, f: () => void) => ouvintes.delete(f),
    }));
    const Tela = mocks.componente!;
    render(<Tela />);
    await screen.findByTestId("agenda-lista-appt");
    celular = false;
    act(() => ouvintes.forEach((f) => f()));
    expect((await screen.findByTestId("colunas")).textContent).toBe("Bia,Caio");
    expect(screen.queryByRole("tab", { name: "Lista" })).toBeNull();
  });
});

describe("Agenda: toque na aba antes de saber que é celular", () => {
  it("quem toca em Dia enquanto a tela ainda parece desktop não volta para a Lista", async () => {
    let celular = false;
    const ouvintes = new Set<() => void>();
    vi.stubGlobal("matchMedia", (consulta: string) => ({
      get matches() {
        return celular && consulta === "(max-width: 767px)";
      },
      media: consulta,
      addEventListener: (_: string, f: () => void) => ouvintes.add(f),
      removeEventListener: (_: string, f: () => void) => ouvintes.delete(f),
    }));
    const Tela = mocks.componente!;
    render(<Tela />);
    // a hidratação ainda não soube que a tela é de celular: a pessoa toca em "Dia"
    await trocarAba("Dia");
    celular = true;
    act(() => ouvintes.forEach((f) => f()));
    // sem a guarda, o efeito "abrir na Lista" desfazia o toque
    const dia = await screen.findByRole("tab", { name: "Dia" });
    expect(dia.getAttribute("data-state")).toBe("active");
    expect(screen.getByRole("tab", { name: "Lista" }).getAttribute("data-state")).toBe("inactive");
  });
});

describe("Agenda no desktop", () => {
  it("não tem a aba Lista, abre no Dia com todas as colunas e a Semana segue em grade", async () => {
    simularTela(false);
    const Tela = mocks.componente!;
    render(<Tela />);
    expect((await screen.findByTestId("colunas")).textContent).toBe("Bia,Caio");
    expect(screen.queryByRole("tab", { name: "Lista" })).toBeNull();
    expect(screen.queryByLabelText("Profissional")).toBeNull();
    // sem barra fixa nem ⋯: os Bloqueios seguem como aba e a data fica no cabeçalho
    expect(screen.queryByTestId("agenda-barra-do-dia")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mais opções da Agenda" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Bloqueios" })).toBeTruthy();
    expect(screen.getByLabelText("Data")).toBeTruthy();
    // no desktop o arraste existe e o subtítulo continua a dizer
    expect(screen.getByText(/arraste para remarcar/)).toBeTruthy();
    await trocarAba("Semana");
    expect(await screen.findByTestId("grade-da-semana")).toBeTruthy();
    expect(screen.queryAllByTestId("semana-dia")).toHaveLength(0);
  });
});
