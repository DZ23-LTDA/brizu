// @vitest-environment jsdom
// Quem entrou na conta não digita de novo nome e telefone: vêm da ficha da conta.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({
  resposta: { data: null, error: null } as { data: unknown; error: unknown },
  rejeita: false,
  chamadas: [] as Array<[string, ...unknown[]]>,
}));
vi.mock("@/integrations/supabase/client", () => {
  const consulta: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "order"]) {
    consulta[m] = (...a: unknown[]) => {
      banco.chamadas.push([m, ...a]);
      return consulta;
    };
  }
  consulta.limit = (...a: unknown[]) => {
    banco.chamadas.push(["limit", ...a]);
    return banco.rejeita ? Promise.reject(new Error("rede")) : Promise.resolve(banco.resposta);
  };
  return {
    supabase: {
      auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
      from: (t: string) => {
        banco.chamadas.push(["from", t]);
        return consulta;
      },
    },
  };
});
vi.mock("@/components/turnstile-widget", () => ({ TurnstileWidget: () => null }));
vi.mock("@/lib/financeiro/pagamento-agendamento", async (original) => ({
  ...(await original<object>()),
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

beforeEach(() => {
  banco.resposta = { data: null, error: null };
  banco.rejeita = false;
  banco.chamadas = [];
});
afterEach(cleanup);

const inicio = new Date("2026-12-20T13:00:00Z");
const slot = {
  start: inicio,
  end: new Date(inicio.getTime() + 1_800_000),
  iso: inicio.toISOString(),
  label: "10:00",
};
const montar = (
  extra: { authedUser?: { id: string; email: string | null } | null; dadosIniciais?: object } = {},
) =>
  render(
    <StepClientInfo
      shop={{ id: "l", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
      service={{ id: "s1", name: "Massagem", price: 120 } as never}
      professional={{ id: "p1", name: "Ana" } as never}
      slot={slot}
      authedUser={
        extra.authedUser === undefined
          ? { id: "11111111-2222-4333-8444-555555555555", email: "a@b.com" }
          : extra.authedUser
      }
      dadosIniciais={extra.dadosIniciais as never}
      onBooked={() => {}}
      onHorarioOcupado={() => {}}
      onEnvio={() => ({ terminar: () => {}, confirmadoForaDaTela: () => {} })}
    />,
  );
const MARIA = { id: "11111111-2222-4333-8444-555555555555", email: "a@b.com" };
const ui = (authedUser: { id: string; email: string | null } | null) => (
  <StepClientInfo
    shop={{ id: "l", slug: "loja", name: "Loja", timezone: "America/Sao_Paulo" } as never}
    service={{ id: "s1", name: "Massagem", price: 120 } as never}
    professional={{ id: "p1", name: "Ana" } as never}
    slot={slot}
    authedUser={authedUser}
    onBooked={() => {}}
    onHorarioOcupado={() => {}}
    onEnvio={() => ({ terminar: () => {}, confirmadoForaDaTela: () => {} })}
  />
);
const nome = () => (screen.getByLabelText("Nome") as HTMLInputElement).value;
const telefone = () => (screen.getByLabelText("Telefone") as HTMLInputElement).value;

describe("dados da conta no passo de dados", () => {
  it("logado com ficha: nome e telefone vêm da conta, com aviso de que pode corrigir", async () => {
    banco.resposta = {
      data: [{ name: "Maria Souza", phone: "61999990000", shop_id: "outra" }],
      error: null,
    };
    montar();
    await waitFor(() => expect(nome()).toBe("Maria Souza"));
    expect(telefone()).toBe("(61) 99999-0000");
    expect(screen.getByTestId("dados-da-conta").textContent).toBe(
      "Preenchemos com os dados da sua conta. Pode corrigir.",
    );
    // a ficha da PRÓPRIA conta, sem anonimizada
    expect(banco.chamadas).toContainEqual([
      "eq",
      "auth_user_id",
      "11111111-2222-4333-8444-555555555555",
    ]);
    expect(banco.chamadas).toContainEqual(["is", "anonimizada_em", null]);
  });

  it("deslogado: não lê nada da conta e os campos ficam em branco", async () => {
    montar({ authedUser: null });
    await Promise.resolve();
    expect(banco.chamadas.some(([m]) => m === "from")).toBe(false);
    expect(nome()).toBe("");
    expect(telefone()).toBe("");
    expect(screen.queryByTestId("dados-da-conta")).toBeNull();
  });

  it("conta sem ficha: em branco, sem aviso", async () => {
    montar();
    await waitFor(() => expect(banco.chamadas.some(([m]) => m === "limit")).toBe(true));
    await Promise.resolve();
    expect(nome()).toBe("");
    expect(screen.queryByTestId("dados-da-conta")).toBeNull();
  });

  it("erro de leitura ou sem rede: em branco, o agendamento segue possível", async () => {
    banco.rejeita = true;
    montar();
    await waitFor(() => expect(banco.chamadas.some(([m]) => m === "limit")).toBe(true));
    await Promise.resolve();
    expect(nome()).toBe("");
    expect(screen.getByRole("button", { name: /agendar|finalizar|confirmar/i })).toBeTruthy();
    cleanup();
    banco.rejeita = false;
    banco.resposta = { data: null, error: { message: "x" } };
    montar();
    await Promise.resolve();
    expect(nome()).toBe("");
  });

  it("o que a pessoa já tinha digitado nunca é trocado pelo da conta", async () => {
    banco.resposta = {
      data: [{ name: "Maria Souza", phone: "61999990000", shop_id: "outra" }],
      error: null,
    };
    montar({ dadosIniciais: { name: "Outra Pessoa", phone: "(11) 98888-7777" } });
    await waitFor(() => expect(banco.chamadas.some(([m]) => m === "limit")).toBe(true));
    await Promise.resolve();
    expect(nome()).toBe("Outra Pessoa");
    expect(telefone()).toBe("(11) 98888-7777");
    expect(screen.queryByTestId("dados-da-conta")).toBeNull();
  });

  it("a conta saiu com o passo aberto: o que ela preencheu é desfeito, o aviso some", async () => {
    banco.resposta = {
      data: [{ name: "Maria Souza", phone: "61999990000", shop_id: "outra" }],
      error: null,
    };
    const { rerender } = render(ui(MARIA));
    await waitFor(() => expect(nome()).toBe("Maria Souza"));
    rerender(ui(null));
    await waitFor(() => expect(nome()).toBe(""));
    expect(telefone()).toBe("");
    expect(screen.queryByTestId("dados-da-conta")).toBeNull();
  });

  it("a conta trocou: os dados da anterior saem e os da nova entram", async () => {
    banco.resposta = {
      data: [{ name: "Maria Souza", phone: "61999990000", shop_id: "outra" }],
      error: null,
    };
    const { rerender } = render(ui(MARIA));
    await waitFor(() => expect(nome()).toBe("Maria Souza"));
    banco.resposta = {
      data: [{ name: "João Lima", phone: "11988887777", shop_id: "outra" }],
      error: null,
    };
    rerender(ui({ id: "22222222-2222-4333-8444-555555555555", email: null }));
    await waitFor(() => expect(nome()).toBe("João Lima"));
    expect(telefone()).toBe("(11) 98888-7777");
  });

  it("o que a pessoa corrigiu depois do preenchimento fica, mesmo se a conta sair", async () => {
    banco.resposta = {
      data: [{ name: "Maria Souza", phone: "61999990000", shop_id: "outra" }],
      error: null,
    };
    const { rerender } = render(ui(MARIA));
    await waitFor(() => expect(nome()).toBe("Maria Souza"));
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Maria S. Souza" } });
    rerender(ui(null));
    await waitFor(() => expect(telefone()).toBe(""));
    expect(nome()).toBe("Maria S. Souza");
  });

  it("com fichas em várias lojas: a desta loja vence a mais recente de outra", async () => {
    banco.resposta = {
      data: [
        { name: "Maria Recente", phone: "61999990000", shop_id: "outra" },
        { name: "Maria da Loja", phone: "11988887777", shop_id: "l" },
      ],
      error: null,
    };
    render(ui(MARIA));
    await waitFor(() => expect(nome()).toBe("Maria da Loja"));
    expect(telefone()).toBe("(11) 98888-7777");
  });

  it("ficha com telefone ou nome inválidos: só preenche o que presta", async () => {
    banco.resposta = { data: [{ name: "M", phone: "61999990000", shop_id: "outra" }], error: null };
    montar();
    await waitFor(() => expect(telefone()).toBe("(61) 99999-0000"));
    expect(nome()).toBe("");
  });

  describe("pessoa da equipe logada agendando pelo link público", () => {
    const EQUIPE = {
      id: "99999999-2222-4333-8444-555555555555",
      email: "equipe@estabelecimento.com",
    };

    it("sem ficha de cliente própria: nada é preenchido, nem o aviso", async () => {
      banco.resposta = { data: [], error: null };
      render(ui(EQUIPE));
      await waitFor(() => expect(banco.chamadas.some(([m]) => m === "limit")).toBe(true));
      await Promise.resolve();
      expect(nome()).toBe("");
      expect(telefone()).toBe("");
      expect(screen.queryByTestId("dados-da-conta")).toBeNull();
      // a consulta é só pela ficha da PRÓPRIA conta: nada da equipe nem de clientes da loja
      expect(banco.chamadas).toContainEqual(["eq", "auth_user_id", EQUIPE.id]);
    });

    it("com ficha própria entra o dado dela e a frase aparece; trocar pelos do cliente prevalece e nada volta", async () => {
      banco.resposta = {
        data: [{ name: "Paula da Equipe", phone: "61999990000", shop_id: "outra" }],
        error: null,
      };
      const { rerender } = render(ui(EQUIPE));
      await waitFor(() => expect(nome()).toBe("Paula da Equipe"));
      expect(screen.getByTestId("dados-da-conta")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Cliente Verdadeiro" } });
      fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: "11977776666" } });
      // nada volta: nem com a tela se redesenhando nem com o tempo passando
      rerender(ui({ ...EQUIPE }));
      await new Promise((ok) => setTimeout(ok, 50));
      expect(nome()).toBe("Cliente Verdadeiro");
      expect(telefone()).not.toBe("(61) 99999-0000");
      expect(telefone().replace(/\D/g, "")).toBe("11977776666");
    });
  });
});
