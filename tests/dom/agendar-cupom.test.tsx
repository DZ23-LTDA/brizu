// @vitest-environment jsdom
// Cupom no agendamento: campo só para quem entrou na conta (a RPC exige auth);
// quem não entrou vê como usar sem perder o horário; e, acima de tudo, o resgate
// roda DEPOIS de criar o atendimento — se o cupom falhar, o horário continua
// marcado e a tela diz com clareza que o desconto não entrou.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookingConfirmationData } from "@/components/booking-wizard/BookingConfirmation";

const banco = vi.hoisted(() => ({
  // resposta de qualquer .select (ficha da conta): sem ficha, campos em branco
  resposta: { data: null, error: null } as { data: unknown; error: unknown },
  // resposta da RPC brizu_resgatar_cupom_no_agendamento, configurável por teste
  rpc: { data: null, error: null } as { data: unknown; error: unknown },
  rpcLanca: false,
  chamadasRpc: [] as Array<[string, unknown]>,
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "order"]) consulta[m] = () => consulta;
  consulta.limit = () => Promise.resolve(banco.resposta);
  return {
    supabase: {
      auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
      from: () => consulta,
      rpc: (nome: string, args: unknown) => {
        banco.chamadasRpc.push([nome, args]);
        if (banco.rpcLanca) return Promise.reject(new Error("rede"));
        // 3661: o StepClientInfo pré-preenche pela função de contato; aqui a conta não tem ficha
        if (nome === "brizu_meu_contato") return Promise.resolve({ data: [], error: null });
        return Promise.resolve(banco.rpc);
      },
    },
  };
});
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<object>()),
  // pagamento presencial (LOCAL): o campo de cupom aparece e o resgate pode rodar
  previsaoDaCobranca: () =>
    Promise.resolve({ cobraOnline: false, valorCentavos: 0, meios: [] as string[] }),
}));
vi.mock("@/lib/loja/politica-publica.functions", () => ({
  lerPoliticaPublica: () => Promise.resolve({ politica: null, pedeSinal: false }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const { StepClientInfo } = await import("@/components/booking-wizard/StepClientInfo");

const inicio = new Date("2026-12-20T13:00:00Z");
const slot = {
  start: inicio,
  end: new Date(inicio.getTime() + 1_800_000),
  iso: inicio.toISOString(),
  label: "10:00",
};
const LOGADO = { id: "11111111-2222-4333-8444-555555555555", email: "a@b.com" };

let ultimoBooked: BookingConfirmationData | null = null;
const montar = (authedUser: { id: string; email: string | null } | null) => {
  ultimoBooked = null;
  return render(
    <StepClientInfo
      shop={{ id: "l", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
      service={{ id: "s1", name: "Massagem", price: 120, precoEmTexto: "R$ 120,00" } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      slot={slot}
      authedUser={authedUser}
      onBooked={(c) => {
        ultimoBooked = c;
      }}
      onHorarioOcupado={() => {}}
      onEnvio={() => ({ terminar: () => {}, confirmadoForaDaTela: () => {} })}
    />,
  );
};

const preencher = () => {
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente Teste" } });
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "11999990000" } });
};

const agendarComCupom = async (codigo: string) => {
  preencher();
  const campo = screen.getByTestId("campo-cupom-agendamento");
  fireEvent.change(campo, { target: { value: codigo } });
  const enviar = screen.getByRole("button", { name: /agendar|finalizar|confirmar/i });
  await waitFor(() => expect((enviar as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(enviar);
  await waitFor(() => expect(ultimoBooked).not.toBeNull());
};

beforeEach(() => {
  banco.resposta = { data: null, error: null };
  banco.rpc = { data: null, error: null };
  banco.rpcLanca = false;
  banco.chamadasRpc = [];
  // o POST do booking sempre cria o atendimento neste conjunto de testes
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ok: true, appointment_id: "ag-1", token: null }),
      } as Response),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("cupom no agendamento", () => {
  it("logado e pagamento presencial: o campo de cupom aparece", async () => {
    montar(LOGADO);
    await waitFor(() => expect(screen.getByTestId("campo-cupom-agendamento")).toBeTruthy());
    expect(screen.queryByTestId("cupom-precisa-login")).toBeNull();
  });

  it("sem login: não há campo, mas um aviso com caminho para entrar", async () => {
    montar(null);
    const aviso = await screen.findByTestId("cupom-precisa-login");
    expect(aviso.textContent).toMatch(/Entre na sua conta/i);
    // o link de login volta para esta loja (o rascunho fica guardado no caminho de login)
    expect(aviso.querySelector("a")?.getAttribute("href")).toMatch(/loja/);
    expect(screen.queryByTestId("campo-cupom-agendamento")).toBeNull();
  });

  it("cupom aplicado: o desconto entra no total da confirmação", async () => {
    banco.rpc = {
      data: [{ ok: true, discount_cents: 2000, price: 100, reason: null }],
      error: null,
    };
    montar(LOGADO);
    await waitFor(() => expect(screen.getByTestId("campo-cupom-agendamento")).toBeTruthy());
    await agendarComCupom("BRIZU20");
    // 3661: o pré-preenchimento (brizu_meu_contato) roda antes; o resgate do cupom é outra chamada.
    // Resgatado UMA vez (não zero, não repetido): dois resgates cobrariam/dobrariam o desconto.
    expect(
      banco.chamadasRpc.filter(([n]) => n === "brizu_resgatar_cupom_no_agendamento"),
    ).toHaveLength(1);
    expect(ultimoBooked!.agendamento.id).toBe("ag-1");
    expect(ultimoBooked!.avisoDoCupom?.tipo).toBe("ok");
    expect(ultimoBooked!.precoEmTexto).toContain("100");
  });

  it("cupom recusado: o horário continua marcado e a tela diz que o desconto não entrou", async () => {
    banco.rpc = {
      data: [{ ok: false, discount_cents: 0, price: 120, reason: "expirado" }],
      error: null,
    };
    montar(LOGADO);
    await waitFor(() => expect(screen.getByTestId("campo-cupom-agendamento")).toBeTruthy());
    await agendarComCupom("VENCIDO");
    // o agendamento VALE (tem id) mesmo com o cupom recusado
    expect(ultimoBooked!.agendamento.id).toBe("ag-1");
    expect(ultimoBooked!.avisoDoCupom?.tipo).toBe("aviso");
    expect(ultimoBooked!.avisoDoCupom?.texto).toMatch(/não entrou|desconto/i);
    // o total segue cheio (o cupom não aplicou)
    expect(ultimoBooked!.precoEmTexto).toBe("R$ 120,00");
  });

  it("falha de rede no resgate: o horário continua marcado e a tela avisa", async () => {
    banco.rpcLanca = true;
    montar(LOGADO);
    await waitFor(() => expect(screen.getByTestId("campo-cupom-agendamento")).toBeTruthy());
    await agendarComCupom("QUALQUER");
    expect(ultimoBooked!.agendamento.id).toBe("ag-1");
    expect(ultimoBooked!.avisoDoCupom?.tipo).toBe("aviso");
  });
});
