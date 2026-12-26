import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Operação de Hoje (aberta também à recepção): marcar falta pede confirmação com a prévia
// e REGISTRA a falta para cobrança. Antes o "Hoje" só trocava o status e a falta marcada
// aqui nunca virava evento cobrável. A prévia é só informativa: o que vai ao servidor da
// cobrança é apenas o id do atendimento.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  loja: { id: "loja-a", timezone: "America/Sao_Paulo" } as { id: string; timezone?: string } | null,
  faltas: [] as unknown[],
  atendimentoEm: null as string | null,
  status: vi.fn(),
  checkin: vi.fn(),
  registrar: vi.fn(),
  previa: vi.fn(),
  pago: vi.fn(),
  navegar: vi.fn(),
  toastInfo: vi.fn(),
  respostaDaComanda: null as unknown,
  toastErro: vi.fn(),
  toastOk: vi.fn(),
  toastAviso: vi.fn(),
  filtros: [] as Array<[string, string]>,
  rpcs: [] as Array<[string, unknown]>,
  falharLeitura: false,
  erroDaLeitura: { message: "caiu" } as { message: string },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => mocks.navegar,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja?.id, loading: false }),
}));
vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastErro,
    success: mocks.toastOk,
    info: mocks.toastInfo,
    warning: mocks.toastAviso,
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/pago-no-cancelamento.functions", () => ({
  pagoDoAtendimento: (a: unknown) => mocks.pago(a),
}));
vi.mock("@/lib/financeiro/consumption.functions", () => ({
  setAppointmentStatusServer: (a: unknown) => mocks.status(a),
  confirmarPrecoDoAtendimento: vi.fn(),
}));
vi.mock("@/lib/agenda-v2.functions", () => ({
  checkInPelaEquipe: (a: unknown) => mocks.checkin(a),
}));
vi.mock("@/lib/financeiro/revenue-protection.functions", () => ({
  recordNoShow: (a: unknown) => mocks.registrar(a),
  previaDaFalta: (a: unknown) => mocks.previa(a),
  faltasSemRegistro: () => Promise.resolve({ ok: true, faltas: mocks.faltas, truncado: false }),
  JANELA_FALTAS_SEM_REGISTRO_DIAS: 60,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    // o histórico do atendimento só é lido quando alguém abre "Ver histórico"
    rpc: (nome: string, args: unknown) => {
      // os avisos de devolução que falhou, de contestação e de quem pediu para sair têm os testes deles
      if (
        nome === "brizu_devolucoes_que_falharam" ||
        nome === "brizu_contestacoes_da_loja" ||
        nome === "brizu_saidas_da_equipe" ||
        nome === "brizu_saldo_negativo_da_loja"
      )
        return Promise.resolve({ data: [], error: null });
      mocks.rpcs.push([nome, args]);
      if (nome === "brizu_abrir_comanda_do_atendimento")
        return Promise.resolve(mocks.respostaDaComanda);
      return Promise.resolve({
        data: [
          {
            criado_em: new Date().toISOString(),
            evento: "status",
            de: "confirmed",
            para: "no_show",
            quem: "Rui",
            quem_e_cliente: false,
            origem: "equipe",
            motivo: null,
          },
        ],
        error: null,
      });
    },
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        gte: (_coluna: string, valor: string) => {
          mocks.filtros.push(["gte", valor]);
          return q;
        },
        lt: (_coluna: string, valor: string) => {
          mocks.filtros.push(["lt", valor]);
          return q;
        },
        order: () =>
          Promise.resolve(
            mocks.falharLeitura
              ? { data: null, error: mocks.erroDaLeitura }
              : {
                  data: [
                    {
                      id: "ag-1",
                      starts_at: mocks.atendimentoEm ?? new Date().toISOString(),
                      ends_at: new Date().toISOString(),
                      status: "confirmed",
                      checked_in_at: null,
                      price: 50,
                      client: { name: "Ana", phone: "1" },
                      professional: { name: "Bia" },
                      service: { name: "Corte" },
                    },
                  ],
                  error: null,
                },
          ),
        update: () => q,
        // a observação do cliente (003405), lida numa consulta só
        in: () =>
          Promise.resolve({
            data: [{ appointment_id: "ag-1", texto: "prefiro tesoura" }],
            error: null,
          }),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/hoje");

/** o botão de cancelar só abre depois da conferência do valor pago online */
const liberado = (caixa: HTMLElement) =>
  waitFor(() =>
    expect(
      (within(caixa).getByRole("button", { name: "Cancelar atendimento" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );

/** o app tem o provedor na raiz: o aviso de quem pediu para sair o usa */
function Consultas({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  // sem valor pago online, salvo quando o teste disser
  mocks.pago.mockReset().mockResolvedValue({ ok: true, pago: null });
  // o banco grava o evento junto com a falta e o servidor devolve o valor gravado
  mocks.status.mockReset().mockResolvedValue({
    ok: true,
    idempotentHit: false,
    falta: { eventId: "evt-1", chargeAmount: 25 },
  });
  mocks.checkin.mockReset().mockResolvedValue({ ok: true, ja_feito: false });
  mocks.registrar.mockReset().mockResolvedValue({ ok: true, eventId: "evt-1" });
  // a prévia pode dizer QUALQUER valor: ele não pode chegar à cobrança
  mocks.previa.mockReset().mockResolvedValue({
    ok: true,
    percent: 50,
    amount: 25,
    precoDoAtendimento: 50,
    jaRegistrada: false,
  });
  mocks.toastErro.mockReset();
  mocks.toastOk.mockReset();
  mocks.filtros = [];
  mocks.rpcs = [];
  mocks.faltas = [];
  mocks.atendimentoEm = null;
  mocks.falharLeitura = false;
  mocks.erroDaLeitura = { message: "caiu" };
});
afterEach(cleanup);

async function abrirConfirmacao() {
  const Tela = mocks.componente!;
  render(<Tela />, { wrapper: Consultas });
  // falta e cancelar ficam no "⋯" do cartão (tabela única das ações); o menu abre pelo teclado
  fireEvent.keyDown(await screen.findByRole("button", { name: /^mais ações de ana/i }), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: /marcar falta de ana/i }));
  return await screen.findByRole("alertdialog");
}

describe("Hoje: histórico do atendimento sob demanda", () => {
  it("fechado por padrão (nenhuma leitura); ao abrir lê só aquele atendimento e mostra quem fez; fechar esconde", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    const abrir = await screen.findByRole("button", { name: /Ver histórico de Ana/ });
    expect(abrir.getAttribute("aria-expanded")).toBe("false");
    expect(mocks.rpcs).toEqual([]);
    fireEvent.click(abrir);
    expect(await screen.findByText(/Falta marcada por Rui/)).toBeTruthy();
    expect(mocks.rpcs).toEqual([["brizu_historico_do_atendimento", { _appointment_id: "ag-1" }]]);
    const fechar = screen.getByRole("button", { name: /Ocultar histórico de Ana/ });
    expect(fechar.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(fechar);
    expect(screen.queryByText(/Falta marcada por Rui/)).toBeNull();
  });
});

describe("Hoje: marcar falta", () => {
  it("o botão de falta tem rótulo e não marca nada com um clique: abre a confirmação com a prévia", async () => {
    const dialogo = await abrirConfirmacao();
    expect(within(dialogo).getByText(/Ana às .*\(Corte\)/)).toBeTruthy();
    expect(
      await within(dialogo).findByText(/Cobrança prevista: R\$\s?25,00 \(50% do atendimento\)/),
    ).toBeTruthy();
    expect(mocks.previa).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1" },
    });
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("botão de cancelar também tem rótulo (F28)", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    fireEvent.keyDown(await screen.findByRole("button", { name: /^mais ações de ana/i }), {
      key: "Enter",
    });
    expect(
      await screen.findByRole("menuitem", { name: /cancelar o atendimento de ana/i }),
    ).toBeTruthy();
  });

  it("voltar não grava nada", async () => {
    const dialogo = await abrirConfirmacao();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("confirmar grava a falta numa chamada só (o banco grava o evento junto) e mostra o valor", async () => {
    const dialogo = await abrirConfirmacao();
    await within(dialogo).findByText(/Cobrança prevista/);
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() =>
      expect(mocks.toastOk).toHaveBeenCalledWith(
        expect.stringMatching(/registrada para cobrança: R\$\s?25,00/),
      ),
    );
    expect(mocks.status).toHaveBeenCalledWith({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "no_show" },
    });
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("mexer na prévia não muda o que vai ao servidor (só loja, id e status)", async () => {
    mocks.previa.mockResolvedValue({
      ok: true,
      percent: 999,
      amount: 999999,
      precoDoAtendimento: 50,
      jaRegistrada: false,
    });
    const dialogo = await abrirConfirmacao();
    await within(dialogo).findByText(/Cobrança prevista/);
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
    expect(mocks.status.mock.calls[0]![0]).toEqual({
      data: { shopId: "loja-a", appointmentId: "ag-1", status: "no_show" },
    });
  });

  it("prévia indisponível não impede marcar e diz que o servidor calcula", async () => {
    mocks.previa.mockRejectedValue(new Error("rede"));
    const dialogo = await abrirConfirmacao();
    expect(await within(dialogo).findByText(/calculado pelo servidor/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.toastOk).toHaveBeenCalled());
  });

  it("resposta sem o evento: avisa que não marcou e não faz 2ª gravação", async () => {
    mocks.status.mockResolvedValue({ ok: true, idempotentHit: false });
    const dialogo = await abrirConfirmacao();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() =>
      expect(mocks.toastAviso).toHaveBeenCalledWith(expect.stringMatching(/confira o atendimento/)),
    );
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("gravar status que falha (rede) avisa na tela e não registra cobrança", async () => {
    mocks.status.mockRejectedValue(new Error("rede"));
    const dialogo = await abrirConfirmacao();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(
        "Não foi possível marcar a falta. Confira a conexão e tente de novo.",
      ),
    );
    expect(mocks.registrar).not.toHaveBeenCalled();
  });

  it("status recusado (já encerrado) não registra cobrança", async () => {
    mocks.status.mockResolvedValue({ ok: false, code: "INVALID_STATE" });
    const dialogo = await abrirConfirmacao();
    await act(async () => {
      fireEvent.click(within(dialogo).getByRole("button", { name: "Marcar falta" }));
    });
    await waitFor(() => expect(mocks.toastErro).toHaveBeenCalled());
    expect(mocks.registrar).not.toHaveBeenCalled();
  });
});

describe("Hoje: chegada (check-in) pela função do banco", () => {
  it("'Chegou' chama o check-in da equipe com a loja e o id (sem UPDATE pelo navegador)", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    const chegou = await screen.findByRole("button", { name: /chegou/i }, { timeout: 4000 });
    await act(async () => {
      fireEvent.click(chegou);
    });
    await waitFor(() =>
      expect(mocks.checkin).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1" },
      }),
    );
    expect(mocks.toastOk).toHaveBeenCalledWith("Chegada registrada");
  });

  it("atendimento em falta: explica que a gerência desfaz a falta antes", async () => {
    mocks.checkin.mockResolvedValue({ ok: false, code: "EM_FALTA" });
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    const chegou = await screen.findByRole("button", { name: /chegou/i }, { timeout: 4000 });
    await act(async () => {
      fireEvent.click(chegou);
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(expect.stringMatching(/gerência pode desfazer/)),
    );
  });

  it("loja em modo leitura: diz que o plano venceu", async () => {
    mocks.checkin.mockResolvedValue({ ok: false, code: "LOJA_SOMENTE_LEITURA" });
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    const chegou = await screen.findByRole("button", { name: /chegou/i }, { timeout: 4000 });
    await act(async () => {
      fireEvent.click(chegou);
    });
    await waitFor(() =>
      expect(mocks.toastErro).toHaveBeenCalledWith(expect.stringMatching(/regularizado pela dona/)),
    );
  });
});

describe("Hoje: o dia é o da loja e vira à meia-noite", () => {
  // 23:59:55 de 14/12 em São Paulo; em UTC já é dia 15
  const QUASE_MEIA_NOITE = new Date("2026-12-15T02:59:55Z");
  const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(QUASE_MEIA_NOITE);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lê e mostra o dia da loja, e vira sozinho até 10 s depois da meia-noite", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    await passar(0);
    expect(screen.getByText(/14 de dezembro/)).toBeTruthy();
    expect(mocks.filtros).toEqual([
      ["gte", "2026-12-14T03:00:00.000Z"],
      ["lt", "2026-12-15T03:00:00.000Z"],
    ]);

    mocks.filtros = [];
    await passar(10_000);
    expect(screen.getByText(/15 de dezembro/)).toBeTruthy();
    expect(mocks.filtros).toEqual([
      ["gte", "2026-12-15T03:00:00.000Z"],
      ["lt", "2026-12-16T03:00:00.000Z"],
    ]);
  });

  it("se a leitura do dia novo falha, a lista de ontem não fica sob a data nova", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    await passar(0);
    expect(screen.getByRole("heading", { name: "Ana" })).toBeTruthy();

    mocks.falharLeitura = true;
    await passar(10_000);
    expect(screen.queryByRole("heading", { name: "Ana" })).toBeNull();
    // e o dia novo não vira "agenda livre": diz que não carregou, com nova tentativa
    expect(screen.getByRole("alert").textContent).toMatch(/Não foi possível carregar/);
    expect(screen.queryByText(/agenda está livre/)).toBeNull();
  });
});

describe("Hoje: leitura que falha nunca vira agenda livre", () => {
  it("falha na primeira leitura: aviso com Tentar de novo, sem 'Sua agenda está livre'; tentar de novo carrega", async () => {
    mocks.falharLeitura = true;
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toMatch(/Não foi possível carregar os agendamentos de hoje/);
    expect(screen.queryByText(/agenda está livre/)).toBeNull();
    expect(screen.queryByText(/Nenhum agendamento/)).toBeNull();
    mocks.falharLeitura = false;
    await act(async () => {
      fireEvent.click(within(aviso).getByRole("button", { name: "Tentar de novo" }));
    });
    expect(await screen.findByRole("heading", { name: "Ana" })).toBeTruthy();
    expect(screen.queryByText(/Não foi possível carregar/)).toBeNull();
  });

  it("sessão vencida diz para entrar de novo, não só 'tente de novo'", async () => {
    mocks.falharLeitura = true;
    mocks.erroDaLeitura = { message: "JWT expired" };
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    expect((await screen.findByRole("alert")).textContent).toMatch(/Entre de novo/);
  });

  it("releitura que falha mantém a lista e avisa que pode estar desatualizada", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    expect(await screen.findByRole("heading", { name: "Ana" })).toBeTruthy();
    mocks.falharLeitura = true;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Atualizar/ }));
    });
    expect((await screen.findByRole("alert")).textContent).toMatch(/pode estar desatualizada/);
    expect(screen.getByRole("heading", { name: "Ana" })).toBeTruthy();
  });
});

describe("Hoje: cancelar pede confirmação", () => {
  async function pedir() {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    fireEvent.keyDown(await screen.findByRole("button", { name: /^mais ações de ana/i }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /cancelar o atendimento de ana/i }),
    );
    return await screen.findByRole("alertdialog");
  }

  it("abre a caixa com o nome e a hora, o foco em Voltar, e não grava antes de confirmar", async () => {
    const caixa = await pedir();
    expect(within(caixa).getByText("Cancelar este atendimento?")).toBeTruthy();
    expect(within(caixa).getByText(/Ana às /)).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(caixa).getByRole("button", { name: "Voltar" })),
    );
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("confirmar grava o cancelamento; Voltar desiste sem gravar", async () => {
    const caixa = await pedir();
    fireEvent.click(within(caixa).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.status).not.toHaveBeenCalled();
    cleanup();
    const caixa2 = await pedir();
    await liberado(caixa2);
    await act(async () => {
      fireEvent.click(within(caixa2).getByRole("button", { name: "Cancelar atendimento" }));
    });
    await waitFor(() =>
      expect(mocks.status).toHaveBeenCalledWith({
        data: { shopId: "loja-a", appointmentId: "ag-1", status: "canceled" },
      }),
    );
  });

  it("valor pago online: a dona escolhe devolver, e a decisão vai no MESMO pedido de cancelar", async () => {
    mocks.pago.mockResolvedValue({
      ok: true,
      pago: { saldoCentavos: 1500, pagamentoId: "pag-1" },
    });
    mocks.status.mockResolvedValue({ ok: true, idempotentHit: false, devolucao: "devolvida" });
    const caixa = await pedir();
    fireEvent.click(await within(caixa).findByRole("button", { name: "Cancelar e devolver" }));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
    expect(mocks.status).toHaveBeenCalledWith({
      data: {
        shopId: "loja-a",
        appointmentId: "ag-1",
        status: "canceled",
        devolver: { pagamentoId: "pag-1", saldoCentavos: 1500 },
      },
    });
  });

  it("valor pago online: manter cancela e não devolve nada", async () => {
    mocks.pago.mockResolvedValue({
      ok: true,
      pago: { saldoCentavos: 1500, pagamentoId: "pag-1" },
    });
    const caixa = await pedir();
    fireEvent.click(
      await within(caixa).findByRole("button", { name: "Cancelar e manter o valor" }),
    );
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(1));
    expect(mocks.status.mock.calls[0]![0].data).not.toHaveProperty("devolver");
  });
});

describe("Hoje: abrir a comanda do atendimento", () => {
  const abrir = async (resposta: unknown) => {
    mocks.navegar.mockReset();
    mocks.respostaDaComanda = resposta;
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    const botao = await screen.findByRole("button", { name: /^Abrir comanda de Ana às/ });
    await act(async () => {
      fireEvent.click(botao);
    });
    expect(mocks.rpcs).toContainEqual([
      "brizu_abrir_comanda_do_atendimento",
      { _shop_id: "loja-a", _appointment_id: "ag-1" },
    ]);
  };

  it("abre e leva para Comandas com ela escolhida", async () => {
    await abrir({
      data: [{ ok: true, comanda_id: "com-1", situacao: "nova", reason: null }],
      error: null,
    });
    expect(mocks.navegar).toHaveBeenCalledWith({
      to: "/admin/comandas",
      search: { comanda: "com-1" },
    });
  });

  it("já fechada: avisa onde está e não sai do Hoje", async () => {
    await abrir({
      data: [{ ok: true, comanda_id: "com-1", situacao: "ja_fechada", reason: null }],
      error: null,
    });
    expect(mocks.navegar).not.toHaveBeenCalled();
    expect(mocks.toastInfo).toHaveBeenCalledWith(expect.stringMatching(/já foi fechada/));
  });

  it("sem o valor final: pede o valor em vez de mostrar erro (F1)", async () => {
    mocks.toastErro.mockReset();
    await abrir({
      data: [{ ok: false, comanda_id: null, situacao: null, reason: "preco_a_confirmar" }],
      error: null,
    });
    expect(await screen.findByRole("dialog", { name: "Qual foi o valor final?" })).toBeTruthy();
    expect(mocks.toastErro).not.toHaveBeenCalled();
    expect(mocks.navegar).not.toHaveBeenCalled();
  });

  it("recusa: mostra o motivo em português e não navega", async () => {
    await abrir({ data: null, error: { code: "42501", message: "forbidden" } });
    expect(mocks.navegar).not.toHaveBeenCalled();
    expect(mocks.toastErro).toHaveBeenCalledWith(
      "Você não tem permissão para abrir a comanda neste estabelecimento.",
    );
  });
});

describe("Hoje no fuso da loja", () => {
  const lojaDosOutros = mocks.loja;
  beforeEach(() => {
    // 23:30 de 30/11 em Manaus; em Brasília já é 00:30 de 1º/12
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-12-01T03:30:00.000Z") });
    mocks.loja = { id: "loja-a", timezone: "America/Manaus" };
    mocks.atendimentoEm = "2026-12-01T03:45:00.000Z";
  });
  afterEach(() => {
    cleanup();
    mocks.loja = lojaDosOutros;
    vi.useRealTimers();
  });

  it("o dia, a hora do cartão e a hora dos botões são os de Manaus", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    expect(await screen.findByText("23:45")).toBeInTheDocument();
    expect(screen.getByText(/segunda-feira, 30 de novembro/i)).toBeInTheDocument();
    expect(mocks.filtros).toEqual([
      ["gte", "2026-11-30T04:00:00.000Z"],
      ["lt", "2026-12-01T04:00:00.000Z"],
    ]);
    expect(screen.getByRole("button", { name: "Mais ações de Ana às 23:45" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /comanda de Ana às 23:45/ })).toBeInTheDocument();
    const historico = screen.getByRole("button", { name: "Ver histórico de Ana às 23:45" });
    fireEvent.click(historico);
    expect(await screen.findByText(/23:3\d/)).toBeInTheDocument();
  });

  it.each([
    ["falta", /marcar falta de ana às 23:45/i],
    ["cancelamento", /cancelar o atendimento de ana às 23:45/i],
  ])("a confirmação de %s diz a hora de Manaus", async (_acao, item) => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    fireEvent.keyDown(await screen.findByRole("button", { name: /^mais ações de ana/i }), {
      key: "Enter",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
    expect(
      within(await screen.findByRole("alertdialog")).getByText(/Ana às 23:45 \(Corte\)/),
    ).toBeInTheDocument();
  });

  it("a falta sem registro mostra o dia e a hora de Manaus", async () => {
    mocks.faltas = [{ id: "f-1", starts_at: "2026-12-01T03:15:00.000Z", cliente: "Caio" }];
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    fireEvent.click(await screen.findByRole("button", { name: /ver falta/i }));
    expect(screen.getAllByText(/Caio em 30\/11\/2026 às 23:15/).length).toBeGreaterThan(0);
  });

  it("vira o dia à meia-noite de Manaus, não à de Brasília", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    await screen.findByText("23:45");
    mocks.filtros = [];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20 * 60_000);
    });
    expect(screen.getByText(/segunda-feira, 30 de novembro/i)).toBeInTheDocument();
    expect(mocks.filtros).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11 * 60_000);
    });
    expect(screen.getByText(/terça-feira, 1 de dezembro/i)).toBeInTheDocument();
    expect(mocks.filtros[0]).toEqual(["gte", "2026-12-01T04:00:00.000Z"]);
  });

  it("o pedido do valor final mostra a hora de Manaus", async () => {
    mocks.respostaDaComanda = {
      data: [{ ok: false, comanda_id: null, situacao: null, reason: "preco_a_confirmar" }],
      error: null,
    };
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    fireEvent.click(await screen.findByRole("button", { name: /^Abrir comanda de Ana às/ }));
    const janela = await screen.findByRole("dialog", { name: "Qual foi o valor final?" });
    expect(within(janela).getByText(/Ana às 23:45 \(Corte\)/)).toBeInTheDocument();
  });

  it("a loja que chega depois da tela traz o próprio dia, e nada é lido antes dela", async () => {
    mocks.loja = null;
    const Tela = mocks.componente!;
    const tela = render(<Tela />, { wrapper: Consultas });
    expect(mocks.filtros).toEqual([]);
    mocks.loja = { id: "loja-a", timezone: "America/Manaus" };
    tela.rerender(<Tela />);
    expect(await screen.findByText("23:45")).toBeInTheDocument();
    expect(mocks.filtros[0]).toEqual(["gte", "2026-11-30T04:00:00.000Z"]);
  });
});

describe("Hoje: observação do cliente", () => {
  it("o que o cliente escreveu ao agendar aparece no cartão do horário", async () => {
    const Tela = mocks.componente!;
    render(<Tela />, { wrapper: Consultas });
    expect((await screen.findByText("prefiro tesoura", { exact: false })).textContent).toBe(
      "Observação do cliente: prefiro tesoura",
    );
  });
});
