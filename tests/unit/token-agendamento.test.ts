/**
 * B11.4 — token de posse do agendamento público: só o servidor emite; adulterar,
 * vencer, trocar a chave ou o formato invalida.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  VALIDADE_DO_TOKEN_S,
  emitirTokenDoAgendamento,
  lerTokenDoAgendamento,
} from "@/lib/quest/token-agendamento.server";

const POSSE = {
  agendamentoId: "11111111-1111-4111-8111-111111111111",
  lojaId: "22222222-2222-4222-8222-222222222222",
  clienteId: "33333333-3333-4333-8333-333333333333",
};
const AGORA = Date.parse("2026-11-28T12:00:00Z");
const ambiente = { ...process.env };

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-servico-de-teste";
});
afterEach(() => {
  process.env = { ...ambiente };
});

function trocarDados(token: string, mudar: (o: Record<string, unknown>) => void): string {
  const [v, dados, sig] = token.split(".");
  const obj = JSON.parse(Buffer.from(dados, "base64url").toString("utf8"));
  mudar(obj);
  return [v, Buffer.from(JSON.stringify(obj)).toString("base64url"), sig].join(".");
}

describe("token de posse do agendamento", () => {
  it("ida e volta: devolve a posse com validade de 2 h", () => {
    const t = emitirTokenDoAgendamento(POSSE, AGORA);
    expect(lerTokenDoAgendamento(t, AGORA)).toEqual({
      ...POSSE,
      expiraEm: AGORA / 1000 + VALIDADE_DO_TOKEN_S,
    });
  });

  it("vencido não vale (nem no segundo exato da validade)", () => {
    const t = emitirTokenDoAgendamento(POSSE, AGORA);
    expect(lerTokenDoAgendamento(t, AGORA + VALIDADE_DO_TOKEN_S * 1000)).toBeNull();
    expect(lerTokenDoAgendamento(t, AGORA + VALIDADE_DO_TOKEN_S * 1000 - 1000)).not.toBeNull();
  });

  it("dados adulterados (outro agendamento, outra loja, mais validade) não valem", () => {
    const t = emitirTokenDoAgendamento(POSSE, AGORA);
    const outro = "44444444-4444-4444-8444-444444444444";
    expect(
      lerTokenDoAgendamento(
        trocarDados(t, (o) => (o.a = outro)),
        AGORA,
      ),
    ).toBeNull();
    expect(
      lerTokenDoAgendamento(
        trocarDados(t, (o) => (o.s = outro)),
        AGORA,
      ),
    ).toBeNull();
    expect(
      lerTokenDoAgendamento(
        trocarDados(t, (o) => (o.c = outro)),
        AGORA,
      ),
    ).toBeNull();
    expect(
      lerTokenDoAgendamento(
        trocarDados(t, (o) => (o.e = Number(o.e) + 86400)),
        AGORA,
      ),
    ).toBeNull();
  });

  it("assinatura trocada, versão trocada ou formato quebrado não valem", () => {
    const t = emitirTokenDoAgendamento(POSSE, AGORA);
    const [v, dados, sig] = t.split(".");
    const sigTrocada = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(lerTokenDoAgendamento([v, dados, sigTrocada].join("."), AGORA)).toBeNull();
    expect(lerTokenDoAgendamento(["v2", dados, sig].join("."), AGORA)).toBeNull();
    for (const ruim of ["", "abc", `${t}.x`, 123, null, "v1..", "x".repeat(2000)]) {
      expect(lerTokenDoAgendamento(ruim, AGORA)).toBeNull();
    }
  });

  it("emitido com outra chave de servidor não vale; sem chave, nada vale", () => {
    const t = emitirTokenDoAgendamento(POSSE, AGORA);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "outra-chave";
    expect(lerTokenDoAgendamento(t, AGORA)).toBeNull();
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(lerTokenDoAgendamento(t, AGORA)).toBeNull();
    expect(() => emitirTokenDoAgendamento(POSSE, AGORA)).toThrow("TOKEN_AGENDAMENTO_SEM_CHAVE");
  });

  it("só emite para ids válidos", () => {
    expect(() => emitirTokenDoAgendamento({ ...POSSE, clienteId: "x" }, AGORA)).toThrow(
      "TOKEN_AGENDAMENTO_ID_INVALIDO",
    );
  });
});

describe("token no navegador: exato por pagamento", () => {
  it("com o id do pagamento, nunca cai no último token de outro agendamento", async () => {
    const mapa = new Map<string, string>();
    const sessao = {
      getItem: (k: string) => mapa.get(k) ?? null,
      setItem: (k: string, val: string) => void mapa.set(k, val),
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { sessionStorage: sessao },
    });
    try {
      const { guardarToken, lerToken } = await import("@/lib/financeiro/pagamento-agendamento");
      guardarToken("token-A", "pag-A");
      guardarToken("token-B", "pag-B"); // outro agendamento, depois, na mesma aba
      expect(lerToken("pag-A")).toBe("token-A");
      expect(lerToken("pag-desconhecido")).toBeNull();
      // G1: não existe "último token"; URL sem ?p não consulta agendamento nenhum
      expect(lerToken()).toBeNull();
    } finally {
      // @ts-expect-error limpeza do window simulado
      delete globalThis.window;
    }
  });
});
