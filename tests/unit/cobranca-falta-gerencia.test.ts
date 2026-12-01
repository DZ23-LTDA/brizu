/**
 * Correção 2c (decisão do orquestrador): cadastrar o cartão do cliente e cobrar
 * a falta no cartão salvo é da DONA ou da GERÊNCIA (`is_shop_manager`), não da
 * recepção nem do profissional. Por comportamento: recepção recebe o aviso
 * claro (SO_GERENCIA) e NADA chega à Stripe nem ao banco; gerente passa da
 * conferência. Erro ao conferir fecha.
 *
 * E a cobrança da falta não cobra duas vezes (achado alto do Codex): reserva
 * atômica do evento antes da Stripe, chave de idempotência por tentativa,
 * resultado incerto fica 'pending' (nunca cobrança nova automática) e falha ao
 * gravar depois de cobrar NÃO libera nova cobrança.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  gerencia: false as boolean | "erro",
  stripe: vi.fn(),
  chaves: [] as Array<string | undefined>,
  gravacoes: [] as Array<{ tabela: string; valores: unknown }>,
  rpcs: [] as string[],
  evento: { status: "registered" as string, erro: null as string | null },
  erroPI: null as null | Record<string, unknown>,
  falhaAoGravarCobranca: false,
  statusPI: "succeeded",
  // status, na Stripe, do PaymentIntent de uma tentativa anterior
  statusPIAnterior: "requires_payment_method",
  piAnterior: null as string | null,
  // loja do cliente (para provar o filtro por loja) e falha do lançamento no razão
  lojaDoCliente: "3a674076-695b-4c1c-8350-96920ad25824",
  falhaFinanceiro: false,
  // quantas gravações de 'failed' falham seguidas
  falhaAoLiberar: 0,
  // valor da falta no banco na hora da reserva (edição concorrente)
  valorNoBanco: 30,
  // dono do cartão na Stripe (attach) e falha ao gravar o customer (setup)
  donoDoCartao: "cus_1" as string | null,
  semCustomer: false,
  falhaAoGravarCustomer: false,
  // agendamento da falta e, a cada leitura, de qual cliente ele é
  eventoApt: null as string | null,
  aptClientes: [] as string[],
  // metadata do customer na Stripe (de quem ele é)
  customerDe: {
    cliente: "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb",
    loja: "3a674076-695b-4c1c-8350-96920ad25824",
  },
  // segura a criação do PaymentIntent para dois pedidos se cruzarem
  segurarPI: null as null | Promise<void>,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/stripe.server", () => ({
  ambienteStripe: () => "sandbox",
  getStripeErrorMessage: (e: { message?: string }) => e?.message ?? "erro",
  createStripeClient: () => {
    const conta = (nome: string) => async (_p: unknown, opcoes?: { idempotencyKey?: string }) => {
      if (nome === "payment") {
        estado.chaves.push(opcoes?.idempotencyKey);
        if (estado.segurarPI) await estado.segurarPI;
        if (estado.erroPI) throw Object.assign(new Error("stripe"), estado.erroPI);
      }
      estado.stripe(nome);
      return {
        id: `${nome}_1`,
        client_secret: "segredo",
        status: nome === "payment" ? estado.statusPI : "succeeded",
      };
    };
    return {
      paymentMethods: {
        retrieve: async () => {
          estado.stripe("pm_retrieve");
          return { id: "pm_x", customer: estado.donoDoCartao };
        },
      },
      customers: {
        create: conta("customer"),
        retrieve: async (id: string) => ({
          id,
          metadata: {
            dz23_client_id: estado.customerDe.cliente,
            dz23_shop_id: estado.customerDe.loja,
          },
        }),
      },
      setupIntents: { create: conta("setup") },
      paymentIntents: {
        create: conta("payment"),
        retrieve: async (id: string) => ({ id, status: estado.statusPIAnterior }),
      },
    };
  },
}));

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const CLIENTE = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const EVENTO = "9b1f0c2e-4d5a-4b6c-8d7e-0f1a2b3c4d5e";

function consulta(tabela: string) {
  const filtros: Record<string, unknown> = {};
  const linha = () =>
    tabela === "clients"
      ? filtros.shop_id !== undefined && filtros.shop_id !== estado.lojaDoCliente
        ? null
        : {
            id: CLIENTE,
            shop_id: estado.lojaDoCliente,
            name: "Cliente",
            email: null,
            phone: null,
            stripe_customer_id: estado.semCustomer ? null : "cus_1",
            default_payment_method_id: "pm_1",
          }
      : tabela === "barber_no_show_events"
        ? {
            id: EVENTO,
            shop_id: LOJA,
            client_id: CLIENTE,
            appointment_id: estado.eventoApt,
            scheduled_at: new Date().toISOString(),
            charge_amount: 30,
            charge_status: estado.evento.status,
            stripe_payment_intent_id: estado.piAnterior,
          }
        : tabela === "appointments"
          ? { shop_id: LOJA, client_id: estado.aptClientes.shift() ?? CLIENTE }
          : null;
  let valores: Record<string, unknown> | null = null;
  let inserindo = false;
  let entre: string[] | null = null;
  // o UPDATE do evento se aplica de uma vez ao ser lido (como no banco)
  const aplicar = () => {
    if (
      tabela === "clients" &&
      valores &&
      "stripe_customer_id" in valores &&
      estado.falhaAoGravarCustomer
    ) {
      return { data: null, error: { message: "banco fora" } };
    }
    if (inserindo && tabela === "finance_entries" && estado.falhaFinanceiro) {
      return { data: null, error: { message: "razão fora" } };
    }
    if (tabela !== "barber_no_show_events" || !valores) return { data: null, error: null };
    if (entre) {
      if (!entre.includes(estado.evento.status)) return { data: [], error: null };
      // compara-e-troca: o valor lido tem de ser o que está no banco
      if (filtros.charge_amount !== undefined && filtros.charge_amount !== estado.valorNoBanco) {
        return { data: [], error: null };
      }
    }
    // falha só a gravação COMPLETA da cobrança (com o status); a gravação de
    // conferência que vem depois (sem status) passa
    if (
      estado.falhaAoGravarCobranca &&
      Boolean(valores.stripe_payment_intent_id) &&
      "charge_status" in valores
    ) {
      return { data: null, error: { message: "banco fora" } };
    }
    if (valores.charge_status === "failed" && estado.falhaAoLiberar > 0) {
      estado.falhaAoLiberar -= 1;
      return { data: null, error: { message: "banco fora" } };
    }
    if (typeof valores.charge_status === "string") estado.evento.status = valores.charge_status;
    if ("stripe_error" in valores) estado.evento.erro = valores.stripe_error as string | null;
    return { data: [{ id: EVENTO }], error: null };
  };
  const q = {
    select: () => proxy,
    eq: (coluna: string, valor: unknown) => {
      filtros[coluna] = valor;
      return proxy;
    },
    in: (_c: string, lista: string[]) => {
      entre = lista;
      return proxy;
    },
    single: async () => ({ data: linha(), error: null }),
    maybeSingle: async () => ({ data: linha(), error: null }),
    update: (v: Record<string, unknown>) => {
      estado.gravacoes.push({ tabela, valores: v });
      valores = v;
      return proxy;
    },
    insert: (v: unknown) => {
      estado.gravacoes.push({ tabela, valores: v });
      inserindo = true;
      return proxy;
    },
    then: (ok: (v: unknown) => unknown) => ok(aplicar()),
  };
  // qualquer outro encadeamento (ilike, order, limit...) só devolve a consulta
  const proxy: typeof q = new Proxy(q, {
    get: (alvo, nome) =>
      nome in alvo ? (alvo as Record<string | symbol, unknown>)[nome] : () => proxy,
  });
  return proxy;
}
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (t: string) => consulta(t),
    // a regra de gerência é conferida pelo servidor (brizu_gerencia_da_loja)
    rpc: async (nome: string) => {
      estado.rpcs.push(nome);
      if (nome !== "brizu_gerencia_da_loja") return { data: null, error: null };
      if (estado.gerencia === "erro") return { data: null, error: { message: "fora" } };
      return { data: estado.gerencia, error: null };
    },
  },
}));

const contexto = () => ({
  userId: "usuario-1",
  // a sessão do usuário não decide mais a regra de dinheiro
  supabase: { rpc: async () => ({ data: true, error: null }) },
});

type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const cobrar = async () => {
  const { chargeNoShowEvent } = await import("@/lib/revenue-charges.functions");
  return (chargeNoShowEvent as unknown as Fn)({ data: { eventId: EVENTO }, context: contexto() });
};

// carrega os módulos antes: dois import() dinâmicos do mesmo módulo simulado ao
// mesmo tempo (o teste de concorrência) podiam pegar o módulo real
beforeAll(async () => {
  await import("@/integrations/supabase/client.server");
  await import("@/lib/stripe.server");
  await import("@/lib/revenue-charges.functions");
  // importar sob carga (CI de outras sessões) passa de 10 s: sem prazo maior,
  // o vitest pula o arquivo inteiro em silêncio ("skipped")
}, 120_000);

beforeEach(() => {
  estado.gerencia = false;
  estado.stripe.mockClear();
  estado.chaves = [];
  estado.gravacoes = [];
  estado.rpcs = [];
  estado.evento = { status: "registered", erro: null };
  estado.erroPI = null;
  estado.falhaAoGravarCobranca = false;
  estado.statusPI = "succeeded";
  estado.lojaDoCliente = LOJA;
  estado.statusPIAnterior = "requires_payment_method";
  estado.piAnterior = null;
  estado.falhaFinanceiro = false;
  estado.falhaAoLiberar = 0;
  estado.valorNoBanco = 30;
  estado.donoDoCartao = "cus_1";
  estado.semCustomer = false;
  estado.falhaAoGravarCustomer = false;
  estado.customerDe = { cliente: CLIENTE, loja: LOJA };
  estado.eventoApt = null;
  estado.aptClientes = [];
  estado.segurarPI = null;
});
afterEach(() => vi.clearAllMocks());

describe("cartão do cliente e cobrança de falta: só dona ou gerência", () => {
  it("recepção ou profissional: aviso claro, sem Stripe e sem gravar nada", async () => {
    const m = await import("@/lib/revenue-charges.functions");
    const chamadas: Array<[Fn, unknown]> = [
      [m.setupClientPaymentMethod as unknown as Fn, { clientId: CLIENTE }],
      [
        m.attachClientPaymentMethod as unknown as Fn,
        { clientId: CLIENTE, paymentMethodId: "pm_x" },
      ],
      [m.chargeNoShowEvent as unknown as Fn, { eventId: EVENTO }],
    ];
    for (const [fn, data] of chamadas) {
      const r = await fn({ data, context: contexto() });
      expect(r).toEqual({ error: m.SO_GERENCIA, codigo: "SO_GERENCIA" });
    }
    expect(estado.stripe).not.toHaveBeenCalled();
    expect(estado.gravacoes).toEqual([]);
    // a conferência é a regra de gerência, não mais a de qualquer membro
    expect(estado.rpcs).toEqual([
      "brizu_gerencia_da_loja",
      "brizu_gerencia_da_loja",
      "brizu_gerencia_da_loja",
    ]);
  });

  it("erro ao conferir a gerência: não cobra e pede para tentar de novo (não diz 'sem permissão')", async () => {
    estado.gerencia = "erro";
    expect(await cobrar()).toMatchObject({ codigo: "TENTAR_DE_NOVO" });
    expect(estado.stripe).not.toHaveBeenCalled();
    expect(estado.chaves).toEqual([]);
  });

  it("gerência passa da conferência e chega à Stripe", async () => {
    estado.gerencia = true;
    const { setupClientPaymentMethod } = await import("@/lib/revenue-charges.functions");
    const r = await (setupClientPaymentMethod as unknown as Fn)({
      data: { clientId: CLIENTE },
      context: contexto(),
    });
    expect(r).toMatchObject({ clientSecret: "segredo" });
    expect(estado.stripe).toHaveBeenCalledWith("setup");
  });
});

describe("cobrança de falta: nunca cobra duas vezes", () => {
  beforeEach(() => {
    estado.gerencia = true;
  });

  it("dois pedidos ao mesmo tempo: só um chega à Stripe", async () => {
    // o primeiro pedido fica PARADO dentro da Stripe (evento já reservado);
    // o segundo chega nesse meio-tempo
    let soltar!: () => void;
    estado.segurarPI = new Promise<void>((r) => (soltar = r));
    const a = cobrar();
    await vi.waitFor(() => expect(estado.chaves).toHaveLength(1));
    const rb = await cobrar();
    expect(rb).toMatchObject({ codigo: "COBRANCA_EM_ANDAMENTO" });
    soltar();
    expect(await a).toMatchObject({ ok: true });
    expect(estado.chaves).toHaveLength(1);
    expect(estado.evento.status).toBe("paid");
  });

  it("falta editada entre a leitura e a reserva (valor mudou): não cobra", async () => {
    estado.valorNoBanco = 45;
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_EM_ANDAMENTO" });
    expect(estado.chaves).toEqual([]);
    expect(estado.evento.status).toBe("registered");
  });

  it("customer gravado é de OUTRO cliente (metadata na Stripe): não cobra, volta para 'failed'", async () => {
    estado.customerDe = { cliente: "outro-cliente", loja: LOJA };
    expect(await cobrar()).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.chaves).toEqual([]);
    expect(estado.evento.status).toBe("failed");
  });

  it("cartão salvo é de OUTRO customer: não cobra, volta para 'failed'", async () => {
    estado.donoDoCartao = "cus_de_outro";
    expect(await cobrar()).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.chaves).toEqual([]);
    expect(estado.evento.status).toBe("failed");
  });

  it("agendamento muda de cliente entre a leitura e a reserva: não chega à Stripe", async () => {
    estado.eventoApt = "apt-1";
    // 1ª leitura (antes da reserva) bate; a releitura (depois) já é de outro
    estado.aptClientes = [CLIENTE, "outro-cliente"];
    expect(await cobrar()).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.chaves).toEqual([]);
    expect(estado.evento.status).toBe("failed");
  });

  it("falta 'failed' com PaymentIntent anterior ainda em andamento: não cobra de novo", async () => {
    estado.evento.status = "failed";
    estado.piAnterior = "pi_anterior";
    estado.statusPIAnterior = "processing";
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_ANTERIOR_EM_ABERTO" });
    expect(estado.chaves).toEqual([]);
    // recusado de vez na Stripe: pode tentar de novo
    estado.statusPIAnterior = "requires_payment_method";
    expect(await cobrar()).toMatchObject({ ok: true });
  });

  it("cliente de OUTRA loja: não cobra nem reserva o evento", async () => {
    estado.lojaDoCliente = "00000000-0000-4000-8000-00000000b0b0";
    expect(await cobrar()).toMatchObject({ codigo: "OUTRA_LOJA" });
    expect(estado.chaves).toEqual([]);
    expect(estado.evento.status).toBe("registered");
  });

  it("cobrou e o razão falhou: sucesso com financeiroPendente e marca no evento", async () => {
    estado.falhaFinanceiro = true;
    expect(await cobrar()).toMatchObject({ ok: true, financeiroPendente: true });
    expect(estado.evento.status).toBe("paid");
    expect(estado.evento.erro).toMatch(/receita não lançada no razão .*lançar manualmente/);
    estado.falhaFinanceiro = false;
  });

  it("cada tentativa vai com chave de idempotência própria do evento", async () => {
    await cobrar();
    expect(estado.chaves[0]).toMatch(new RegExp(`^brizu-falta-${EVENTO}-`));
  });

  it("falta já paga ou em andamento: não chega à Stripe", async () => {
    estado.evento.status = "pending";
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_EM_ANDAMENTO" });
    estado.evento.status = "paid";
    expect(await cobrar()).toMatchObject({ error: "evento já cobrado" });
    expect(estado.chaves).toEqual([]);
  });

  it("recusa definitiva da Stripe (4xx, credencial, 429): 'failed' e pode tentar de novo", async () => {
    for (const erro of [
      { type: "StripeInvalidRequestError", statusCode: 400, message: "cliente inexistente" },
      { type: "StripeAuthenticationError", statusCode: 401, message: "chave recusada" },
      { type: "StripeRateLimitError", statusCode: 429, message: "limite" },
    ]) {
      estado.evento.status = "registered";
      estado.erroPI = erro;
      expect(await cobrar(), erro.type).toMatchObject({ error: erro.message });
      expect(estado.evento.status, erro.type).toBe("failed");
    }
  });

  it("recusa definitiva e a liberação falha duas vezes: avisa (nada cobrado, falta travada)", async () => {
    estado.erroPI = { type: "StripeCardError", message: "cartão recusado" };
    estado.falhaAoLiberar = 2;
    expect(await cobrar()).toMatchObject({ codigo: "LIBERACAO_PENDENTE" });
    expect(estado.evento.status).toBe("pending");
    // uma falha só: a segunda tentativa libera
    estado.evento.status = "registered";
    estado.falhaAoLiberar = 1;
    expect(await cobrar()).toMatchObject({ error: "cartão recusado" });
    expect(estado.evento.status).toBe("failed");
  });

  it("cartão recusado: volta para 'failed' e pode tentar de novo", async () => {
    estado.erroPI = { type: "StripeCardError", message: "cartão recusado" };
    expect(await cobrar()).toMatchObject({ error: "cartão recusado" });
    expect(estado.evento.status).toBe("failed");
    estado.erroPI = null;
    expect(await cobrar()).toMatchObject({ ok: true });
    expect(estado.chaves).toHaveLength(2);
    expect(estado.chaves[0]).not.toBe(estado.chaves[1]);
  });

  it("PaymentIntent ainda em andamento (processing): fica 'pending', nova tentativa NÃO cobra", async () => {
    estado.statusPI = "processing";
    expect(await cobrar()).toMatchObject({ error: "Stripe status=processing" });
    expect(estado.evento.status).toBe("pending");
    expect(estado.evento.erro).toMatch(/conferir na Stripe/);
    estado.statusPI = "succeeded";
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_EM_ANDAMENTO" });
    expect(estado.chaves).toHaveLength(1);
  });

  it("recusa definitiva no PaymentIntent (requires_payment_method): 'failed', pode tentar de novo", async () => {
    estado.statusPI = "requires_payment_method";
    await cobrar();
    expect(estado.evento.status).toBe("failed");
    estado.statusPI = "succeeded";
    expect(await cobrar()).toMatchObject({ ok: true });
    expect(estado.chaves).toHaveLength(2);
  });

  it("resultado incerto (rede ou 5xx): fica 'pending' e nova tentativa NÃO cobra", async () => {
    estado.erroPI = { type: "StripeAPIError", statusCode: 502, message: "fora" };
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_INCERTA" });
    expect(estado.evento.status).toBe("pending");
    estado.evento.status = "registered";
    estado.erroPI = { type: "StripeConnectionError", message: "rede" };
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_INCERTA" });
    expect(estado.evento.status).toBe("pending");
    expect(estado.evento.erro).toMatch(/conferir na Stripe/);
    estado.erroPI = null;
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_EM_ANDAMENTO" });
    // duas tentativas incertas (502 e rede); a terceira nem chega à Stripe
    expect(estado.chaves).toHaveLength(2);
  });

  it("cobrou e não gravou: sobe erro, evento fica 'pending' (não libera cobrar de novo)", async () => {
    estado.falhaAoGravarCobranca = true;
    await expect(cobrar()).rejects.toThrow("NO_SHOW_STATE_PERSIST_FAILED");
    expect(estado.evento.status).toBe("pending");
    // fica marcado para conferência, com o PaymentIntent
    expect(estado.evento.erro).toMatch(/cobrado na Stripe .*conferir/);
    expect(
      estado.gravacoes.some(
        (g) =>
          (g.valores as Record<string, unknown>).stripe_payment_intent_id === "payment_1" &&
          !("charge_status" in (g.valores as Record<string, unknown>)),
      ),
    ).toBe(true);
    estado.falhaAoGravarCobranca = false;
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_EM_ANDAMENTO" });
    expect(estado.chaves).toHaveLength(1);
  });
});

describe("cadastro do cartão: o cartão é do cliente e o vínculo fica gravado", () => {
  beforeEach(() => {
    estado.gerencia = true;
  });
  const anexar = async (pm = "pm_x") => {
    const { attachClientPaymentMethod } = await import("@/lib/revenue-charges.functions");
    return (attachClientPaymentMethod as unknown as Fn)({
      data: { clientId: CLIENTE, paymentMethodId: pm },
      context: contexto(),
    });
  };

  it("cartão de OUTRO customer na Stripe: não grava", async () => {
    estado.donoDoCartao = "cus_de_outro";
    expect(await anexar()).toMatchObject({ codigo: "CARTAO_DE_OUTRO" });
    expect(estado.gravacoes.filter((g) => g.tabela === "clients")).toEqual([]);
  });

  it("cartão sem customer na Stripe: não grava", async () => {
    estado.donoDoCartao = null;
    expect(await anexar()).toMatchObject({ codigo: "CARTAO_DE_OUTRO" });
    expect(estado.gravacoes.filter((g) => g.tabela === "clients")).toEqual([]);
  });

  it("customer gravado é de OUTRO cliente: o cartão não é gravado", async () => {
    estado.customerDe = { cliente: "outro-cliente", loja: LOJA };
    expect(await anexar()).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.gravacoes.filter((g) => g.tabela === "clients")).toEqual([]);
  });

  it("cartão do próprio cliente: grava", async () => {
    expect(await anexar()).toEqual({ ok: true });
    expect(estado.gravacoes.filter((g) => g.tabela === "clients")).toHaveLength(1);
  });

  it("customer já gravado é de OUTRO cliente: não abre o SetupIntent", async () => {
    estado.customerDe = { cliente: "outro-cliente", loja: LOJA };
    const { setupClientPaymentMethod } = await import("@/lib/revenue-charges.functions");
    const r = await (setupClientPaymentMethod as unknown as Fn)({
      data: { clientId: CLIENTE },
      context: contexto(),
    });
    expect(r).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.stripe).not.toHaveBeenCalledWith("setup");
  });

  it("customer criado e não gravado: não abre o SetupIntent", async () => {
    estado.semCustomer = true;
    estado.falhaAoGravarCustomer = true;
    const { setupClientPaymentMethod } = await import("@/lib/revenue-charges.functions");
    const r = await (setupClientPaymentMethod as unknown as Fn)({
      data: { clientId: CLIENTE },
      context: contexto(),
    });
    expect(r).toMatchObject({ error: expect.stringContaining("Não deu para salvar") });
    expect(estado.stripe).toHaveBeenCalledWith("customer");
    expect(estado.stripe).not.toHaveBeenCalledWith("setup");
  });
});
