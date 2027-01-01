// @vitest-environment jsdom
// Quem entrou na conta não digita de novo nome e telefone: vêm da ficha da conta.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpcDeContato, type FichaDeContato } from "../setup/supabase-mock";

// 3661: o contato da conta vem por brizu_meu_contato (a função filtra auth.uid() e anonimizada no
// servidor; o cliente não lê clients direto). banco.resposta é o que a função devolve.
const banco = vi.hoisted(() => ({
  resposta: { data: null, error: null } as { data: unknown; error: unknown },
  rejeita: false,
  chamadasRpc: [] as Array<[string, unknown]>,
  // espião de leitura direta: deslogado não pode ler NADA da conta, nem por rpc nem por .from()
  chamadasFrom: [] as string[],
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
    from: (tabela: string) => {
      banco.chamadasFrom.push(tabela);
      const elo: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit", "maybeSingle", "range"])
        elo[m] = () => elo;
      elo.then = (r: (v: unknown) => unknown) =>
        Promise.resolve({ data: null, error: null }).then(r);
      return elo;
    },
    rpc: (nome: string, args: unknown) => {
      banco.chamadasRpc.push([nome, args]);
      if (banco.rejeita) return Promise.reject(new Error("rede"));
      if (banco.resposta.error) return Promise.resolve({ data: null, error: banco.resposta.error });
      const m = rpcDeContato({
        meuContato: () => banco.resposta.data as FichaDeContato[] | null,
      });
      return Promise.resolve(m[nome]?.(args) ?? { data: null, error: null });
    },
  },
}));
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
  banco.chamadasRpc = [];
  banco.chamadasFrom = [];
});
const leuContato = () => banco.chamadasRpc.some(([n]) => n === "brizu_meu_contato");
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
    // 3661: a ficha da PRÓPRIA conta vem por brizu_meu_contato (a função filtra auth.uid() e
    // anonimizada no servidor — o cliente não lê clients direto). A prova do filtro está no SQL.
    expect(banco.chamadasRpc).toContainEqual(["brizu_meu_contato", undefined]);
  });

  it("deslogado: não lê NADA da conta (nem rpc, nem from) e os campos ficam em branco", async () => {
    montar({ authedUser: null });
    await new Promise((r) => setTimeout(r, 30));
    // nenhuma leitura da conta: nem a função de contato (rpc) nem leitura direta (.from)
    expect(banco.chamadasRpc).toHaveLength(0);
    expect(banco.chamadasFrom).toHaveLength(0);
    expect(leuContato()).toBe(false);
    expect(nome()).toBe("");
    expect(telefone()).toBe("");
    expect(screen.queryByTestId("dados-da-conta")).toBeNull();
  });

  it("conta sem ficha: em branco, sem aviso", async () => {
    // "sem ficha" é a função devolver LISTA VAZIA (não nulo nem erro): a conta existe, mas não tem ficha
    // de contato em nenhuma loja. Fica em branco, sem aviso — diferente de erro/indisponível (teste abaixo).
    banco.resposta = { data: [], error: null };
    montar();
    await waitFor(() => expect(leuContato()).toBe(true));
    await Promise.resolve();
    expect(nome()).toBe("");
    expect(screen.queryByTestId("dados-da-conta")).toBeNull();
  });

  it("erro de leitura ou sem rede: em branco, o agendamento segue possível", async () => {
    banco.rejeita = true;
    montar();
    await waitFor(() => expect(leuContato()).toBe(true));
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

  it("a função de contato falha com dados já digitados: mantém o digitado e ainda dá para agendar (3661)", async () => {
    // brizu_meu_contato indisponível (teto de leitura / sem rede): o StepClientInfo degrada —
    // não trava, não apaga o que a pessoa digitou, e o agendamento segue possível.
    banco.rejeita = true;
    montar({ dadosIniciais: { name: "Outra Pessoa", phone: "(11) 98888-7777" } });
    await waitFor(() => expect(leuContato()).toBe(true));
    await Promise.resolve();
    expect(nome()).toBe("Outra Pessoa");
    expect(telefone()).toBe("(11) 98888-7777");
    expect(screen.getByRole("button", { name: /agendar|finalizar|confirmar/i })).toBeTruthy();
    // sem prefill: não promete ter vindo da conta
    expect(screen.queryByTestId("dados-da-conta")).toBeNull();
  });

  it("o que a pessoa já tinha digitado nunca é trocado pelo da conta", async () => {
    banco.resposta = {
      data: [{ name: "Maria Souza", phone: "61999990000", shop_id: "outra" }],
      error: null,
    };
    montar({ dadosIniciais: { name: "Outra Pessoa", phone: "(11) 98888-7777" } });
    await waitFor(() => expect(leuContato()).toBe(true));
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
      await waitFor(() => expect(leuContato()).toBe(true));
      await Promise.resolve();
      expect(nome()).toBe("");
      expect(telefone()).toBe("");
      expect(screen.queryByTestId("dados-da-conta")).toBeNull();
      // a consulta é só pela ficha da PRÓPRIA conta (brizu_meu_contato filtra auth.uid() no servidor)
      expect(banco.chamadasRpc).toContainEqual(["brizu_meu_contato", undefined]);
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
