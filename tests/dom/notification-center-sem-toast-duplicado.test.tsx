/**
 * Pedido de atendente humano tem UMA central só: a HumanAlertCenter (botão
 * "Atendente"). O sino (NotificationCenter), montado ao lado no painel, não consulta,
 * não conta e não avisa pedidos humanos. Antes o mesmo pedido aparecia nas duas
 * (bug 5 do diagnóstico de desemaranho; correção 7a).
 */
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
  consultas: [] as Array<{ tabela: string; filtros: string[] }>,
  pedidos: [] as unknown[],
  naoLidas: 0,
  avisos: [] as Array<{ tipo: string; criado_em: string }>,
  falhar: false,
  loja: "s1",
  faixas: [] as Array<[string, string]>,
  falharSino: false,
  falharAvisos: false,
  papel: "reception",
  bloqueios: 0,
  rpcs: [] as unknown[],
}));

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;
vi.mock("sonner", () => ({ toast: m.toast }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    active: { shopId: "s1" },
    contexts: [{ kind: "admin", shopId: "s1", role: m.papel }],
  }),
}));
// o sino e a central humana usam a loja ativa (useActiveShop)
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: m.loja, timezone: "America/Manaus" }, loading: false }),
}));
vi.mock("@/lib/atendimento/conversation-handoff.functions", () => ({
  assumeConversation: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, search }: { children: React.ReactNode; to: string; search?: object }) => (
    <a href={search ? `${to}?${new URLSearchParams({ ...search })}` : to}>{children}</a>
  ),
}));
vi.mock("@/integrations/supabase/client", () => {
  function from(tabela: string) {
    const registro = { tabela, filtros: [] as string[], excluidos: [] as string[] };
    m.consultas.push(registro);
    const consulta: Record<string, unknown> = {};
    for (const k of ["select", "neq", "limit", "update"]) {
      consulta[k] = () => consulta;
    }
    for (const k of ["gte", "lt"]) {
      consulta[k] = (coluna: string, valor: string) => {
        if (tabela === "appointments") m.faixas.push([`${coluna} ${k}`, valor]);
        return consulta;
      };
    }
    consulta.eq = (coluna: string) => {
      registro.filtros.push(coluna);
      return consulta;
    };
    consulta.gt = (coluna: string) => {
      registro.filtros.push(coluna);
      return consulta;
    };
    consulta.in = () => consulta;
    consulta.not = (coluna: string, op: string, valor: string) => {
      if (coluna === "status" && op === "in") {
        registro.excluidos = valor.replace(/[()]/g, "").split(",");
      }
      return consulta;
    };
    consulta.order = () => consulta;
    consulta.maybeSingle = async () => ({ data: null, error: null });
    consulta.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve(
        registro.filtros.includes("human_requested")
          ? m.falhar
            ? { data: null, error: { message: "rede fora" } }
            : {
                data: (m.pedidos as Array<{ status?: string }>).filter(
                  (p) => !registro.excluidos.includes(p.status ?? "open"),
                ),
                error: null,
              }
          : m.falharSino && registro.filtros.includes("unread_count")
            ? { count: null, data: null, error: { message: "rede fora" } }
            : {
                count: registro.filtros.includes("unread_count") ? m.naoLidas : 0,
                data: [],
                error: null,
              },
      ).then(ok);
    return consulta;
  }
  const canal = { on: () => canal, subscribe: () => canal };
  return {
    supabase: {
      from,
      rpc: async (nome: string, args: unknown) => {
        if (nome === "brizu_avisos_do_sino")
          return m.falharAvisos
            ? { data: null, error: { message: "rede fora" } }
            : { data: m.avisos, error: null };
        m.rpcs.push([nome, args]);
        return { data: m.bloqueios, error: null };
      },
      channel: () => canal,
      removeChannel: () => undefined,
      auth: { getUser: async () => ({ data: { user: null } }) },
    },
  };
});

import { HumanAlertCenter } from "@/components/human-alert-center";
import { NotificationCenter } from "@/components/notification-center";

const aviso = (tipo: string, criado = new Date()) => ({
  tipo,
  criado_em: criado.toISOString(),
});

function montarPainel(
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  ramos: string[] = [],
) {
  const tela = render(
    <RamosDaTelaProvider value={ramos}>
      <QueryClientProvider client={qc}>
        <HumanAlertCenter />
        <NotificationCenter />
      </QueryClientProvider>
    </RamosDaTelaProvider>,
  );
  return { ...tela, qc };
}
describe("central única de atendimento humano", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.consultas.length = 0;
    localStorage.clear();
    m.naoLidas = 0;
    m.avisos = [];
    m.falharAvisos = false;
    m.falhar = false;
    m.loja = "s1";
    m.falharSino = false;
    m.papel = "reception";
    m.bloqueios = 0;
    m.rpcs.length = 0;
    m.pedidos = [
      {
        id: "c1",
        phone: "5561999990000",
        contact_name: "Maria",
        last_message_preview: "quero falar com alguém",
        human_requested_at: new Date().toISOString(),
        ai_temperature: null,
        ai_memory_summary: null,
        assigned_to: null,
      },
    ];
  });

  it("a gestão vê no sino o bloqueio que o profissional lançou; a recepção nem pergunta", async () => {
    m.bloqueios = 1;
    const { unmount } = montarPainel();
    await waitFor(() => expect(m.consultas.length).toBeGreaterThan(0));
    expect(m.rpcs).toEqual([]);
    unmount();
    m.papel = "manager";
    montarPainel();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
    expect(await screen.findByText("1 bloqueio lançado pela equipe")).toBeTruthy();
    expect(m.rpcs[0]).toEqual(["brizu_bloqueios_da_equipe_a_ver", { _shop_id: "s1" }]);
  });

  it("um pedido gera UM aviso, vindo da central humana", async () => {
    montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    expect(m.toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("Maria solicitou atendimento humano"),
      expect.objectContaining({ id: "human-c1" }),
    );
    // O botão "Atendente" mostra a contagem do pedido.
    expect(screen.getByRole("button", { name: "Pedidos de atendente: 1" })).toBeTruthy();
    expect(
      screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
    ).toContain("1");
  });

  it("o sino não consulta nem conta pedidos humanos", async () => {
    montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    const consultasHumanas = m.consultas.filter((c) => c.filtros.includes("human_requested"));
    // Só a central humana consulta o pedido (uma consulta, não duas).
    expect(consultasHumanas).toHaveLength(1);
    // Sem mensagens, agenda ou avaliações, o sino fica sem número.
    expect(screen.getByRole("button", { name: "Notificações" })).toBeTruthy();
  });

  it("sem pedido pendente, nenhum aviso", async () => {
    m.pedidos = [];
    montarPainel();
    await waitFor(() =>
      expect(m.consultas.some((c) => c.filtros.includes("human_requested"))).toBe(true),
    );
    // Estado observável: a lista respondeu vazia e o botão "Atendente" ficou sem número.
    await waitFor(() =>
      expect(
        screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
      ).toBe("Atendente"),
    );
    expect(m.toast.warning).not.toHaveBeenCalled();
  });

  it("pedido pendente + mensagem nova: o sino conta só a mensagem", async () => {
    m.naoLidas = 2;
    montarPainel();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Notificações 1" })).toBeTruthy(),
    );
    expect(
      screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
    ).toContain("1");
  });

  it("teto do mês da Sofia aparece no sino, com o caminho para a equipe responder", async () => {
    m.avisos = [aviso("sofia.teto_do_mes")];
    montarPainel();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
    expect(await screen.findByText("A Sofia atingiu o limite do mês")).toBeTruthy();
    expect(screen.getByText("As conversas vão para a equipe responder")).toBeTruthy();
  });

  it("Sofia sem contatos novos: diz quem continua atendido e leva às conversas que esperam", async () => {
    m.avisos = [aviso("sofia.sem_contatos_novos")];
    montarPainel();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
    const linha = (
      await screen.findByText("A Sofia parou de responder contatos novos até o fim do mês")
    ).closest("a");
    expect(linha?.textContent).toContain(
      "Quem já é cliente continua sendo atendido por ela. As conversas novas estão chegando para a equipe.",
    );
    expect(linha?.getAttribute("href")).toBe("/admin/atendimento?aba=fila");
  });

  it("acabaram só os áudios: diz que por texto a Sofia continua", async () => {
    m.avisos = [aviso("sofia.sem_audios")];
    montarPainel();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
    expect(await screen.findByText("A Sofia parou de ouvir áudios até o fim do mês")).toBeTruthy();
    expect(screen.getByText(/^Por texto ela continua respondendo\./)).toBeTruthy();
    expect(screen.queryByText("A Sofia atingiu o limite do mês")).toBeNull();
  });

  it("acabou o limite inteiro: fica só esse aviso, porque os parciais deixaram de ser verdade", async () => {
    m.avisos = [
      aviso("sofia.sem_contatos_novos"),
      aviso("sofia.sem_audios"),
      aviso("sofia.teto_do_mes"),
    ];
    montarPainel();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
    expect(await screen.findByText("A Sofia atingiu o limite do mês")).toBeTruthy();
    expect(screen.queryByText(/contatos novos|ouvir áudios/)).toBeNull();
  });

  it("muitas reservas sem conta: aparece no sino e leva para a cobrança de sinal", async () => {
    m.avisos = [aviso("reserva.muitas_sem_conta")];
    montarPainel();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
    const linha = (await screen.findByText("Muitas reservas em pouco tempo")).closest("a");
    expect(linha?.getAttribute("href")).toBe("/admin/configuracoes/recebimentos");
  });

  it("confirmação do telefone suspensa: aparece no sino e leva a conectar o WhatsApp", async () => {
    m.avisos = [aviso("reserva.confirmacao_suspensa")];
    montarPainel();
    fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
    const linha = (await screen.findByText("A confirmação do telefone está suspensa")).closest("a");
    expect(linha?.getAttribute("href")).toBe("/admin/whatsapp");
  });

  it("limite da Sofia sai do sino na virada do mês", async () => {
    const mesPassado = new Date(Date.now() - 32 * 24 * 60 * 60_000);
    m.avisos = [
      aviso("sofia.teto_do_mes", mesPassado),
      aviso("sofia.sem_contatos_novos", mesPassado),
      aviso("sofia.sem_audios", mesPassado),
    ];
    const { qc } = montarPainel();
    await waitFor(() =>
      expect(qc.getQueryData(["notif-avisos", "s1", "u1"])).toEqual({
        sofiaNoTeto: false,
        sofiaSemContatosNovos: false,
        sofiaSemAudios: false,
        muitaReserva: false,
        confirmacaoSuspensa: false,
      }),
    );
    expect(screen.getByRole("button", { name: "Notificações" })).toBeTruthy();
  });

  it("não deu para ler os avisos: o sino diz, em vez de parecer vazio", async () => {
    m.falharAvisos = true;
    montarPainel();
    expect(
      await screen.findByText("Não foi possível verificar todas as notificações agora."),
    ).toBeTruthy();
  });

  it("conversa arquivada com pedido humano não vira alerta", async () => {
    m.pedidos = [{ ...(m.pedidos[0] as object), id: "arq", status: "archived" }];
    montarPainel();
    await waitFor(() =>
      expect(m.consultas.some((c) => c.filtros.includes("human_requested"))).toBe(true),
    );
    await waitFor(() =>
      expect(
        screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
      ).toBe("Atendente"),
    );
    expect(m.toast.warning).not.toHaveBeenCalled();
  });

  it("falha ao ler os pedidos não parece 'nenhum pedido'", async () => {
    m.falhar = true;
    montarPainel();
    await waitFor(() =>
      expect(
        screen.getByText("Não foi possível verificar os pedidos de atendimento agora."),
      ).toBeTruthy(),
    );
    expect(
      screen
        .getByTitle("Clientes pedindo para falar com alguém da equipe")
        .getAttribute("aria-describedby"),
    ).toBe("human-alert-falha");
    expect(m.toast.warning).not.toHaveBeenCalled();
  });
  it("a mesma conversa pede atendente de novo: avisa de novo, mesmo após recarregar o painel", async () => {
    const pedido = m.pedidos[0];
    const primeira = montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem("human-alert-notified:s1:c1")).toBe("1");
    // Assumida em outra aba e o painel fecha ANTES de reler: a marca fica para trás.
    primeira.unmount();
    m.pedidos = [];
    // Recarga: a primeira leitura confirmada sem o pedido limpa a marca.
    const recarga = montarPainel();
    await waitFor(() => expect(localStorage.getItem("human-alert-notified:s1:c1")).toBeNull());
    recarga.unmount();
    // Pede de novo 30 min depois; o banco mantém o human_requested_at antigo.
    m.pedidos = [
      {
        ...(pedido as object),
        human_requested_at: new Date(Date.now() - 30 * 60_000).toISOString(),
      },
    ];
    montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(2));
  });

  it("erro depois de já ter lido: não mostra fila antiga para assumir", async () => {
    const { qc } = montarPainel();
    await waitFor(() =>
      expect(
        screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
      ).toContain("1"),
    );
    m.falhar = true;
    await qc.invalidateQueries().catch(() => undefined);
    await waitFor(() =>
      expect(
        screen
          .getByTitle("Clientes pedindo para falar com alguém da equipe")
          .getAttribute("aria-describedby"),
      ).toBe("human-alert-falha"),
    );
    expect(screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent).toBe(
      "Atendente",
    );
    expect(screen.queryByText("Assumir")).toBeNull();
    // Quando a leitura volta, o mesmo pedido não é reavisado.
    m.falhar = false;
    await qc.invalidateQueries();
    await waitFor(() =>
      expect(
        screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
      ).toContain("1"),
    );
    expect(m.toast.warning).toHaveBeenCalledTimes(1);
  });

  it("armazenamento bloqueado (SecurityError) não derruba o aviso", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("bloqueado", "SecurityError");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("bloqueado", "SecurityError");
    });
    try {
      montarPainel();
      await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it("marca do formato antigo continua valendo: o deploy não reavisa pedidos já avisados", async () => {
    localStorage.setItem("human-alert-notified-c1", "1");
    montarPainel();
    await waitFor(() =>
      expect(
        screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
      ).toContain("1"),
    );
    expect(m.toast.warning).not.toHaveBeenCalled();
    // migrada para o formato novo, que a limpeza conhece
    expect(localStorage.getItem("human-alert-notified:s1:c1")).toBe("1");
    expect(localStorage.getItem("human-alert-notified-c1")).toBeNull();
  });

  it("muitos pedidos sem marca (navegador novo): um aviso-resumo, não uma rajada", async () => {
    const base = m.pedidos[0] as object;
    m.pedidos = [1, 2, 3, 4, 5].map((n) => ({ ...base, id: `c${n}` }));
    montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    expect(m.toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("5 pedidos de atendimento humano aguardando"),
      expect.objectContaining({ id: "human-resumo" }),
    );
    expect(localStorage.getItem("human-alert-notified:s1:c5")).toBe("1");
  });

  it("trocar de loja não reavisa pedidos já avisados na outra loja", async () => {
    localStorage.setItem("human-alert-notified:s2:d1", "1");
    const { rerender, qc } = montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    // Troca para s2, onde d1 já foi avisado antes.
    m.loja = "s2";
    m.pedidos = [{ ...(m.pedidos[0] as object), id: "d1" }];
    rerender(
      <QueryClientProvider client={qc}>
        <HumanAlertCenter />
        <NotificationCenter />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        m.consultas.filter((c) => c.filtros.includes("human_requested")).length,
      ).toBeGreaterThan(1),
    );
    await waitFor(() =>
      expect(
        screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
      ).toContain("1"),
    );
    expect(m.toast.warning).toHaveBeenCalledTimes(1);
  });

  it("marca antiga de conversa de outra loja não é apagada pela varredura", async () => {
    localStorage.setItem("human-alert-notified-outra", "1");
    montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem("human-alert-notified-outra")).toBe("1");
  });

  it("sino: erro numa consulta aparece como falha, sem número falso nem 'nada novo'", async () => {
    m.falharSino = true;
    m.naoLidas = 3;
    m.pedidos = [];
    montarPainel();
    await waitFor(() =>
      expect(
        screen.getByText("Não foi possível verificar todas as notificações agora."),
      ).toBeTruthy(),
    );
    const sino = screen.getByRole("button", { name: "Notificações" });
    expect(sino.getAttribute("aria-describedby")).toBe("notif-falha");
  });

  it("pedido novo numa conversa comigo (atendimento ativo) avisa o dono; com outra pessoa, não", async () => {
    const base = m.pedidos[0] as object;
    m.pedidos = [
      { ...base, id: "meu", contact_name: "Comigo", assigned_to: "u1" },
      { ...base, id: "alheio", contact_name: "Com outro", assigned_to: "outra-pessoa" },
    ];
    montarPainel();
    await waitFor(() => expect(m.toast.warning).toHaveBeenCalledTimes(1));
    expect(m.toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("Comigo solicitou atendimento humano"),
      expect.objectContaining({ id: "human-meu" }),
    );
    expect(
      screen.getByTitle("Clientes pedindo para falar com alguém da equipe").textContent,
    ).toContain("1");
  });

  it("os atendimentos de hoje do sino são os do dia da loja (Manaus)", async () => {
    // 23:30 de 24/12 em Manaus; em Brasília já é 25/12
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T03:30:00Z") });
    try {
      m.faixas = [];
      montarPainel();
      await waitFor(() => expect(m.faixas.length).toBeGreaterThan(1));
      expect(m.faixas).toContainEqual(["starts_at gte", "2026-12-24T04:00:00.000Z"]);
      expect(m.faixas).toContainEqual(["starts_at lt", "2026-12-25T04:00:00.000Z"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(PESSOAS)(
    "o aviso dos contatos novos usa a palavra do ramo (%s)",
    async (ramo, pessoa) => {
      m.avisos = [aviso("sofia.sem_contatos_novos")];
      montarPainel(undefined, [ramo]);
      fireEvent.click(await screen.findByRole("button", { name: "Notificações 1" }));
      expect(
        await screen.findByText(new RegExp(`^Quem já é ${pessoa} continua sendo atendido`)),
      ).toBeTruthy();
    },
  );
});
