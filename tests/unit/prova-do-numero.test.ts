/**
 * Confirmar o número pelo WhatsApp (3448), do lado do servidor: a rota de marcar, a mensagem que chega e a conexão do
 * estabelecimento. O banco é simulado na fronteira; as regras dele estão em tests/sql/confirmar-numero-pelo-whatsapp.sql.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cabecalhoDaProva,
  ehMensagemDaProva,
  mensagemDaProva,
  provaDoCabecalho,
  temCodigoDeProva,
} from "@/lib/atendimento/prova-do-numero";

const PROVA = {
  pedido: "11111111-1111-4111-8111-111111111111",
  segredo: "a".repeat(64),
  codigo: "BZ-ABCD2345",
  vence_em: "2030-01-02T12:10:00Z",
  numero: "5511900003448",
};
const mocks = vi.hoisted(() => ({
  post: async (_: { request: Request }): Promise<Response> => {
    throw new Error("rota não registrada");
  },
  rpc: vi.fn(),
  respostas: {} as Record<string, unknown>,
  linhas: {} as Record<string, unknown>,
  checkRateLimit: vi.fn(),
  numero: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: { server: { handlers: { POST: typeof mocks.post } } }) => {
    mocks.post = o.server.handlers.POST;
    return o;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: mocks.checkRateLimit,
  getClientIp: () => "192.0.2.1",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ numeroConectadoDaLoja: mocks.numero }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: (tabela: string) => {
      const c = {
        select: () => c,
        eq: () => c,
        maybeSingle: async () => ({ data: mocks.linhas[tabela] ?? null, error: null }),
      };
      return c;
    },
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: "conta" } }, error: null })) },
  },
}));

await import("@/routes/api/public/booking");
const { conferirConexaoDaProva, receberProvaDoNumero } =
  await import("@/lib/atendimento/prova-do-numero.server");

const chamadas = (nome: string) =>
  mocks.rpc.mock.calls.filter(([n]) => n === nome).map(([, args]) => args);
const linha = (error: string | null) => [
  { ok: error === null, appointment_id: error ? null : "ag-1", client_id: null, error },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TURNSTILE_DESLIGADO", "1");
  mocks.checkRateLimit.mockResolvedValue({ allowed: true });
  mocks.linhas = { shops: { business_type: "barbearia", active_whatsapp_provider: "evolution" } };
  mocks.respostas = {
    brizu_conexao_da_prova: null,
    brizu_pedir_prova_do_numero: PROVA,
    book_appointment_guest_com_reserva: linha("confirmar_numero"),
    brizu_reservar_com_prova: linha(null),
    brizu_situacao_da_prova: "confirmada",
  };
  mocks.rpc.mockImplementation(async (nome: string) => ({
    data: mocks.respostas[nome] ?? null,
    error: null,
  }));
});
afterEach(() => vi.unstubAllEnvs());

describe("a rota de marcar", () => {
  const marcar = (cabecalhos: Record<string, string> = {}) =>
    mocks.post({
      request: new Request("https://exemplo.invalid/api/public/booking", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "qa-prova-0001",
          ...cabecalhos,
        },
        body: JSON.stringify({
          shop_id: "00000000-0000-4000-8000-000000000001",
          professional_id: "00000000-0000-4000-8000-000000000002",
          service_id: "00000000-0000-4000-8000-000000000003",
          starts_at: "2030-01-02T12:00:00Z",
          ends_at: "2030-01-02T13:00:00Z",
          guest: { name: "Cliente QA", phone: "11900000000" },
        }),
      }),
    });

  it("sem a confirmação: devolve o código a mandar, e não marca", async () => {
    const r = await marcar();
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ ok: false, code: "CONFIRMAR_NUMERO", prova: PROVA });
    expect(chamadas("brizu_pedir_prova_do_numero")).toEqual([
      { _shop_id: "00000000-0000-4000-8000-000000000001", _telefone: "11900000000" },
    ]);
  });

  it("a conexão caiu entre a recusa e o pedido: tentar de novo, sem código vazio", async () => {
    mocks.respostas.brizu_pedir_prova_do_numero = null;
    const r = await marcar();
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ ok: false, code: "TRY_AGAIN" });
  });

  it("com a confirmação: apresenta a prova ao banco e usa a cota própria", async () => {
    const r = await marcar({ "Brizu-Prova": cabecalhoDaProva(PROVA) });
    expect(r.status).toBe(201);
    expect(chamadas("brizu_reservar_com_prova")[0]).toMatchObject({
      _pedido: PROVA.pedido,
      _segredo: PROVA.segredo,
      _idempotency_key: "qa-prova-0001",
    });
    expect(chamadas("book_appointment_guest_com_reserva")).toEqual([]);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      `public_booking_prova:${PROVA.pedido}`,
      10,
      3600,
    );
  });

  it("cabeçalho malformado não conta como prova nem muda de cota", async () => {
    await marcar({ "Brizu-Prova": "qualquer.coisa" });
    expect(chamadas("brizu_reservar_com_prova")).toEqual([]);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith("public_booking:192.0.2.1", 60, 3600);
  });

  it("cabeçalho inventado, usado ou de outro estabelecimento gasta a cota de todo mundo, uma vez só", async () => {
    mocks.respostas.brizu_situacao_da_prova = "vencida";
    mocks.respostas.brizu_reservar_com_prova = linha("confirmar_numero");
    expect((await marcar({ "Brizu-Prova": cabecalhoDaProva(PROVA) })).status).toBe(409);
    expect(chamadas("brizu_situacao_da_prova")).toEqual([
      {
        _pedido: PROVA.pedido,
        _segredo: PROVA.segredo,
        _shop_id: "00000000-0000-4000-8000-000000000001",
      },
    ]);
    const cotas = mocks.checkRateLimit.mock.calls.map(([chave]) => chave);
    expect(cotas.filter((c) => c === "public_booking:192.0.2.1")).toHaveLength(1);
    expect(cotas.some((c) => String(c).startsWith("public_booking_prova"))).toBe(false);
  });

  it("não deu para conferir a prova: cota de todo mundo, e a reserva segue", async () => {
    mocks.rpc.mockImplementation(async (nome: string) =>
      nome === "brizu_situacao_da_prova"
        ? { data: null, error: { code: "57014" } }
        : { data: mocks.respostas[nome] ?? null, error: null },
    );
    expect((await marcar({ "Brizu-Prova": cabecalhoDaProva(PROVA) })).status).toBe(201);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith("public_booking:192.0.2.1", 60, 3600);
  });

  it("confirmou um número e trocou por outro: o código novo gasta a cota comum", async () => {
    mocks.respostas.brizu_reservar_com_prova = linha("confirmar_numero");
    mocks.checkRateLimit.mockImplementation(async (chave: string) => ({
      allowed: chave !== "public_booking:192.0.2.1",
    }));
    expect((await marcar({ "Brizu-Prova": cabecalhoDaProva(PROVA) })).status).toBe(429);
    expect(chamadas("brizu_pedir_prova_do_numero")).toEqual([]);
  });

  it("quem entrou na conta não consulta a conexão nem leva prova", async () => {
    mocks.respostas.book_appointment_guest_com_reserva = linha(null);
    const r = await marcar({
      Authorization: "Bearer token",
      "Brizu-Prova": cabecalhoDaProva(PROVA),
    });
    expect(r.status).toBe(201);
    expect(chamadas("brizu_conexao_da_prova")).toEqual([]);
    expect(chamadas("brizu_reservar_com_prova")).toEqual([]);
  });
});

describe("a conexão do estabelecimento", () => {
  const gravadas = () => chamadas("brizu_gravar_conexao_da_prova").map((a) => a._numero);

  it("quem não pede a confirmação não consulta o provedor", async () => {
    await conferirConexaoDaProva("loja", true);
    expect(mocks.numero).not.toHaveBeenCalled();
  });

  it("vista há menos de um minuto: não consulta de novo, a não ser que mande", async () => {
    mocks.respostas.brizu_conexao_da_prova = new Date(Date.now() - 30_000).toISOString();
    mocks.numero.mockResolvedValue("5511900003448");
    await conferirConexaoDaProva("loja");
    expect(mocks.numero).not.toHaveBeenCalled();
    await conferirConexaoDaProva("loja", true);
    expect(gravadas()).toEqual(["5511900003448"]);
  });

  it("nunca vista (-infinity) consulta; desconectada grava a queda; sem resposta não muda nada", async () => {
    mocks.respostas.brizu_conexao_da_prova = "-infinity";
    mocks.numero.mockResolvedValue(null);
    await conferirConexaoDaProva("loja");
    expect(gravadas()).toEqual([null]);
    mocks.numero.mockResolvedValue(undefined);
    await conferirConexaoDaProva("loja");
    expect(gravadas()).toEqual([null]);
  });

  it("provedor lento: quem está marcando espera no máximo 4 segundos", async () => {
    vi.useFakeTimers();
    try {
      mocks.respostas.brizu_conexao_da_prova = "-infinity";
      mocks.numero.mockReturnValue(new Promise(() => {}));
      let voltou = false;
      const espera = conferirConexaoDaProva("loja").then(() => (voltou = true));
      await vi.advanceTimersByTimeAsync(3_900);
      expect(voltou).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      await espera;
      expect(gravadas()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [true, "2026-01-01", "+55 11 90000-3448", "5511900003448"],
    [false, "2026-01-01", "+55 11 90000-3448", null],
    [true, null, "+55 11 90000-3448", null],
    [true, "2026-01-01", undefined, null],
  ])(
    "conexão oficial: ativa=%s, posse=%s, número=%s grava %s",
    async (enabled, posse, numero, esperado) => {
      mocks.respostas.brizu_conexao_da_prova = "-infinity";
      mocks.linhas = {
        shops: { active_whatsapp_provider: "meta" },
        integration_providers: {
          enabled,
          phone_ownership_verified_at: posse,
          config: { display_phone_number: numero },
        },
      };
      await conferirConexaoDaProva("loja");
      expect(gravadas()).toEqual([esperado]);
      expect(mocks.numero).not.toHaveBeenCalled();
    },
  );
});

describe("a mensagem que chega", () => {
  const texto = mensagemDaProva("Espaço Pessoa", PROVA.codigo);

  it("código pedido pela página: é a confirmação, com ou sem o número de quem mandou", async () => {
    for (const resultado of ["confirmada", "outro_numero", "sem_numero", "sem_efeito"]) {
      mocks.respostas.brizu_receber_prova_do_numero = resultado;
      expect(await receberProvaDoNumero("loja", texto, "5511900000000")).toBe(true);
    }
    expect(await receberProvaDoNumero("loja", texto, null)).toBe(true);
    expect(chamadas("brizu_receber_prova_do_numero").at(-1)).toEqual({
      _shop_id: "loja",
      _texto: texto,
      _telefone: null,
    });
  });

  it("código que ninguém pediu e mensagem comum seguem para a conversa", async () => {
    expect(await receberProvaDoNumero("loja", texto, "5511900000000")).toBe(false);
    mocks.rpc.mockClear();
    for (const t of ["quero marcar às 15h, 11 90000-0000", "BZ-123", "cupom XBZ-ABCD2345", null]) {
      expect(await receberProvaDoNumero("loja", t, "5511900000000")).toBe(false);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("mais de 10 códigos por hora do mesmo número: mensagem comum, e o número não vai na chave", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false });
    expect(await receberProvaDoNumero("loja", texto, "5511900000000")).toBe(false);
    const [chave, limite, janela] = mocks.checkRateLimit.mock.calls[0]!;
    expect([limite, janela]).toEqual([10, 3600]);
    expect(chave).not.toContain("5511900000000");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("banco fora: erro, para o provedor entregar de novo", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "57P01" } });
    await expect(receberProvaDoNumero("loja", texto, "5511900000000")).rejects.toThrow("57P01");
  });
});

describe("o texto e o cabeçalho", () => {
  it("a mensagem diz o que é e avisa quem não está marcando; o código é reconhecido", () => {
    const m = mensagemDaProva("Studio", PROVA.codigo);
    expect(m).toContain("confirmar meu telefone para marcar em Studio");
    expect(m).toContain("Se não é você que está marcando, não envie.");
    expect(temCodigoDeProva(m)).toBe(true);
    expect(temCodigoDeProva(m.toLowerCase())).toBe(true);
  });

  it("só a mensagem pronta sai do histórico da Sofia; quem escreve algo parecido continua lá", () => {
    expect(ehMensagemDaProva(mensagemDaProva("Studio", PROVA.codigo))).toBe(true);
    for (const t of [
      "meu cupom é BZ-ABCD2345",
      "quero confirmar meu telefone para marcar em Studio",
      null,
    ]) {
      expect(ehMensagemDaProva(t)).toBe(false);
    }
  });

  it("o cabeçalho vai e volta; qualquer outra forma não vale", () => {
    expect(provaDoCabecalho(cabecalhoDaProva(PROVA))).toEqual({
      pedido: PROVA.pedido,
      segredo: PROVA.segredo,
    });
    for (const v of [null, "", PROVA.pedido, `${PROVA.pedido}.curto`]) {
      expect(provaDoCabecalho(v)).toBeNull();
    }
  });
});
