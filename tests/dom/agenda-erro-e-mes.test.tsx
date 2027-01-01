import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createContext, useContext, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { instanteNaLoja } from "@/lib/shop-clock";

// Agenda (PLANO-BRIZU 2.3a):
//  - agendamentos que não carregam viravam só um aviso passageiro e a grade vazia
//    como se o dia não tivesse nada; agora a grade dá lugar a um aviso com
//    Tentar de novo;
//  - profissionais que não carregam levavam "Novo" a dizer "Cadastre um
//    profissional"; agora há um aviso e a mensagem diz que não carregou;
//  - a aba Mês lia só o dia e mostrava o mês da semana corrente; agora lê o mês
//    inteiro do campo Data.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  falharAgendamentos: false,
  falharProfissionais: false,
  falharDatasEspeciais: false,
  consultas: [] as Array<{ gte?: string; lte?: string }>,
  mes: null as string | null,
  qtdMes: -1,
  qtdSemana: -1,
  linhasDoMes: 0,
  paginas: 0,
  teto: 1000,
  ordenouPorId: false,
  ordem: [] as string[][],
  toastErro: vi.fn(),
}));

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
// loja ESTÁVEL entre renderizações, como o hook real (o load depende dela)
const LOJA = vi.hoisted(() => ({ id: "loja-a", name: "Loja A" }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: LOJA, shopId: LOJA.id, loading: false }),
}));
// a dona/gerência: os desfazer da Agenda aparecem (a recepção não os vê)
vi.mock("@/hooks/use-gerencia-da-loja", () => ({ useGerenciaDaLoja: () => true }));
vi.mock("@/hooks/use-appointments-realtime", () => ({ useAppointmentsRealtime: () => {} }));
vi.mock("sonner", () => ({
  toast: { error: mocks.toastErro, success: vi.fn(), info: vi.fn(), warning: vi.fn() },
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
  TimelineDay: ({ appointments }: { appointments: unknown[] }) => (
    <div>grade com {appointments.length} agendamentos</div>
  ),
}));
vi.mock("@/components/agenda/week-view", () => ({
  WeekView: ({ appointments }: { appointments: unknown[] }) => {
    mocks.qtdSemana = appointments.length;
    return <div>grade da semana</div>;
  },
}));
vi.mock("@/components/agenda/month-view", () => ({
  MonthView: ({ mesISO, appointments }: { mesISO: string; appointments: unknown[] }) => {
    mocks.mes = mesISO;
    mocks.qtdMes = appointments.length;
    return <div>mapa do mês</div>;
  },
}));
vi.mock("@/components/agenda/blocks-panel", () => ({ BlocksPanel: () => null }));
vi.mock("@/components/agenda/agenda-side-panel", () => ({ AgendaSidePanel: () => null }));
vi.mock("@/components/agenda/quick-booking-dialog", () => ({ QuickBookingDialog: () => null }));
vi.mock("@/components/agenda/pagamento-do-agendamento", () => ({
  PagamentoDoAgendamento: () => null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const consulta: { gte?: string; lte?: string; depoisDe?: number; tamanho?: number } = {};
      if (tabela === "appointments") mocks.consultas.push(consulta);
      const resposta = () => {
        if (tabela === "appointments") {
          if (mocks.falharAgendamentos) return { data: null, error: { message: "falhou" } };
          // leitura por cursor: as linhas depois do id do cursor, até o
          // tamanho pedido e o teto do servidor (`teto` por página)
          if (consulta.tamanho !== undefined) {
            const de = consulta.depoisDe === undefined ? 0 : consulta.depoisDe + 1;
            const fim = Math.min(de + consulta.tamanho, de + mocks.teto, mocks.linhasDoMes);
            const fatia = Array.from({ length: Math.max(0, fim - de) }, (_, i) => ({
              id: `ag-${String(de + i).padStart(6, "0")}`,
              starts_at: "2026-12-08T13:00:00.000Z",
              status: "confirmed",
            }));
            return { data: fatia, error: null };
          }
          return { data: [], error: null };
        }
        if (tabela === "professionals")
          return mocks.falharProfissionais
            ? { data: null, error: { message: "falhou" } }
            : { data: [{ id: "prof-1", name: "Bia" }], error: null };
        return { data: [], error: null };
      };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "lt", "gt", "in", "is", "not", "order"]) {
        q[m] = () => q;
      }
      q.gte = (_c: string, v: string) => {
        // o primeiro gte é o início do período; o segundo, o do cursor
        consulta.gte ??= v;
        return q;
      };
      q.lte = (_c: string, v: string) => {
        consulta.lte = v;
        return q;
      };
      const ordem: string[] = [];
      if (tabela === "appointments") mocks.ordem.push(ordem);
      q.order = (coluna: string, opcoes?: { referencedTable?: string; ascending?: boolean }) => {
        if (tabela === "appointments" && coluna === "id") mocks.ordenouPorId = true;
        if (!opcoes?.referencedTable)
          ordem.push(`${coluna} ${opcoes?.ascending === false ? "desc" : "asc"}`);
        return q;
      };
      // cursor (horário, id): todas as linhas do teste têm o mesmo horário,
      // então o que conta é o id depois do cursor
      q.or = (expr: string) => {
        const id = /id\.gt\.ag-(\d+)/.exec(expr);
        if (id) consulta.depoisDe = Number(id[1]);
        return q;
      };
      q.limit = (n: number, opcoes?: unknown) => {
        // limit da tabela embutida (selos do Dia) não é página
        if (tabela === "appointments" && opcoes === undefined) {
          consulta.tamanho = n;
          mocks.paginas += 1;
        }
        return q;
      };
      q.maybeSingle = () => Promise.resolve({ data: null, error: null });
      q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
        Promise.resolve(resposta()).then(ok, erro);
      return q;
    },
    rpc: () =>
      Promise.resolve(
        mocks.falharDatasEspeciais
          ? { data: null, error: { message: "falhou" } }
          : { data: [], error: null },
      ),
  },
}));

await import("@/routes/_authenticated/admin/agenda");

beforeEach(() => {
  mocks.falharAgendamentos = false;
  mocks.falharProfissionais = false;
  mocks.falharDatasEspeciais = false;
  mocks.consultas = [];
  mocks.mes = null;
  mocks.qtdMes = -1;
  mocks.qtdSemana = -1;
  mocks.linhasDoMes = 0;
  mocks.paginas = 0;
  mocks.teto = 1000;
  mocks.ordenouPorId = false;
  mocks.ordem = [];
  mocks.toastErro.mockReset();
});
afterEach(cleanup);

function renderizar() {
  const Tela = mocks.componente!;
  render(<Tela />);
}

describe("Agenda: leitura que falha", () => {
  it("agendamentos indisponíveis: aviso com Tentar de novo no lugar da grade vazia", async () => {
    mocks.falharAgendamentos = true;
    renderizar();
    const aviso = await screen.findByText(/não foi possível carregar os agendamentos/i);
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText(/grade com/)).toBeNull();

    mocks.falharAgendamentos = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByText("grade com 0 agendamentos")).toBeTruthy();
    expect(screen.queryByText(/não foi possível carregar os agendamentos/i)).toBeNull();
  });

  it("profissionais indisponíveis: aviso, e Novo não manda cadastrar profissional", async () => {
    mocks.falharProfissionais = true;
    renderizar();
    const aviso = await screen.findByText("Não foi possível carregar os profissionais.");
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Novo" }));
    expect(String(mocks.toastErro.mock.calls.at(-1)?.[0])).toMatch(
      /não foi possível carregar os profissionais/i,
    );
    expect(mocks.toastErro).not.toHaveBeenCalledWith("Cadastre um profissional para agendar.");

    mocks.falharProfissionais = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    });
    await waitFor(() =>
      expect(screen.queryByText("Não foi possível carregar os profissionais.")).toBeNull(),
    );
  });
});

describe("Agenda: datas com horário diferente", () => {
  it("sem a leitura, avisa que a grade usa o horário da semana", async () => {
    mocks.falharDatasEspeciais = true;
    renderizar();
    const aviso = await screen.findByText(/não foi possível carregar as datas com horário/i);
    expect(aviso.closest("[role=alert]")).toBeTruthy();
    expect(screen.getByText("grade com 0 agendamentos")).toBeTruthy();
  });
});

describe("Agenda: aba Mês", () => {
  it("lê o mês inteiro do campo Data, na hora da loja, e mostra esse mês", async () => {
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-08" } });
    await screen.findByText("grade com 0 agendamentos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Mês" }));
    });
    await screen.findByText("mapa do mês");
    const ultima = mocks.consultas.at(-1)!;
    expect(ultima.gte).toBe(
      instanteNaLoja("2026-12-01", "00:00", "America/Sao_Paulo").toISOString(),
    );
    expect(ultima.lte).toBe(
      new Date(
        instanteNaLoja("2027-01-01", "00:00", "America/Sao_Paulo").getTime() - 1,
      ).toISOString(),
    );
    // a grade recebe o mês como data pura, o mesmo calendário da consulta
    expect(mocks.mes).toBe("2026-12-01");

    // trocar a data na aba Mês troca o mês lido
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2027-02-15" } });
    await waitFor(() =>
      expect(mocks.consultas.at(-1)?.gte).toBe(
        instanteNaLoja("2027-02-01", "00:00", "America/Sao_Paulo").toISOString(),
      ),
    );
    await waitFor(() => expect(mocks.mes).toBe("2027-02-01"));
  });

  it("mês com mais de 1000 agendamentos vem em páginas, sem truncar", async () => {
    mocks.linhasDoMes = 2345;
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Mês" }));
    });
    await screen.findByText("mapa do mês");
    await waitFor(() => expect(mocks.qtdMes).toBe(2345));
    // 3 páginas com dados e a 4ª vazia, que encerra; ordem total (horário + id)
    expect(mocks.paginas).toBe(4);
    expect(mocks.ordenouPorId).toBe(true);
  });

  it("servidor com teto menor que a página pedida: continua até a página vazia", async () => {
    mocks.linhasDoMes = 1234;
    mocks.teto = 500;
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Mês" }));
    });
    await waitFor(() => expect(mocks.qtdMes).toBe(1234));
  });

  it("mês com exatamente 60.000 agendamentos: mostra tudo (sentinela, não erro)", async () => {
    mocks.linhasDoMes = 60_000;
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Mês" }));
    });
    await waitFor(() => expect(mocks.qtdMes).toBe(60_000));
    expect(screen.queryByText(/não foi possível carregar os agendamentos/i)).toBeNull();
  });

  it("mês acima do teto de páginas: aviso de erro, não mapa incompleto", async () => {
    mocks.linhasDoMes = 70_000;
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Mês" }));
    });
    expect(await screen.findByText(/não foi possível carregar os agendamentos/i)).toBeTruthy();
    expect(screen.queryByText("mapa do mês")).toBeNull();
  });

  it("aba Mês com leitura que falha: aviso, não mapa vazio", async () => {
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    mocks.falharAgendamentos = true;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Mês" }));
    });
    expect(await screen.findByText(/não foi possível carregar os agendamentos/i)).toBeTruthy();
    expect(screen.queryByText("mapa do mês")).toBeNull();
  });
});

describe("Agenda: aba Semana", () => {
  it("semana com mais de 1000 agendamentos vem em páginas, sem truncar", async () => {
    mocks.linhasDoMes = 2345;
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Semana" }));
    });
    await screen.findByText("grade da semana");
    await waitFor(() => expect(mocks.qtdSemana).toBe(2345));
    expect(mocks.paginas).toBe(4);
    expect(mocks.ordenouPorId).toBe(true);
    // ordem total igual à do cursor: horário, depois id
    expect(mocks.ordem.at(-1)).toEqual(["starts_at asc", "id asc"]);
  });

  it("semana acima do teto: aviso de erro, não grade incompleta", async () => {
    mocks.linhasDoMes = 70_000;
    renderizar();
    await screen.findByText("grade com 0 agendamentos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "aba Semana" }));
    });
    expect(await screen.findByText(/não foi possível carregar os agendamentos/i)).toBeTruthy();
    expect(screen.queryByText("grade da semana")).toBeNull();
  });
});
