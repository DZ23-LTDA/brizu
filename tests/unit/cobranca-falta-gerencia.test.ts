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
  naoGravado: null as unknown,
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
  falhaTentativa: false,
  paramsPI: null as null | Record<string, unknown>,
  falhaPM: null as null | { type: string; statusCode?: number },
  // última mudança da falta: há 2 horas (passou da espera para cobrar de novo)
  atualizadoEm: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  pisDaFalta: [] as Array<{ id: string; status: string; metadata: Record<string, string> }>,
  receitaNoRazao: false,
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/financeiro/stripe.server", () => ({
  ambienteStripe: () => "sandbox",
  getStripeErrorMessage: (e: { message?: string }) => e?.message ?? "erro",
  createStripeClient: () => {
    const conta = (nome: string) => async (p: unknown, opcoes?: { idempotencyKey?: string }) => {
      if (nome === "payment") {
        estado.chaves.push(opcoes?.idempotencyKey);
        estado.paramsPI = p as Record<string, unknown>;
        if (estado.segurarPI) await estado.segurarPI;
        if (estado.erroPI) throw Object.assign(new Error("stripe"), estado.erroPI);
      }
      estado.stripe(nome);
      return {
        id: `${nome}_1`,
        client_secret: "segredo",
        status: nome === "payment" ? estado.statusPI : "succeeded",
        created: 1764590400,
      };
    };
    return {
      paymentMethods: {
        retrieve: async () => {
          if (estado.falhaPM) throw Object.assign(new Error("stripe"), estado.falhaPM);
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
        retrieve: async (id: string) => {
          if (estado.statusPIAnterior === "sumiu") {
            throw Object.assign(new Error("No such payment_intent"), { code: "resource_missing" });
          }
          return { id, status: estado.statusPIAnterior };
        },
        // tentativas desta falta que a Stripe já tem (lista do customer e busca)
        list: async () => ({ data: estado.pisDaFalta, has_more: false }),
        search: async () => ({ data: estado.pisDaFalta, has_more: false, next_page: null }),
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
            stripe_error: estado.evento.erro,
            stripe_payment_intent_id: estado.piAnterior,
            updated_at: estado.atualizadoEm,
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
    if (inserindo && tabela === "brizu_tentativas_cobranca_falta" && estado.falhaTentativa) {
      return { data: null, error: { message: "banco fora" } };
    }
    if (inserindo && tabela === "finance_entries" && estado.falhaFinanceiro) {
      return { data: null, error: { message: "razão fora" } };
    }
    if (tabela === "finance_entries") {
      // o razão "guarda" o lançamento: a leitura seguinte o encontra
      if (inserindo) estado.receitaNoRazao = true;
      else return { data: estado.receitaNoRazao ? [{ id: "fe_1" }] : [], error: null };
    }
    if (tabela !== "barber_no_show_events" || !valores) return { data: null, error: null };
    // compara-e-troca pelo status (gravação final da cobrança: só se segue 'pending')
    if (filtros.charge_status !== undefined && filtros.charge_status !== estado.evento.status) {
      return { data: [], error: null };
    }
    // e pela marca da reserva: se a conferência trocou a marca no meio, não grava
    if (filtros.stripe_error !== undefined && filtros.stripe_error !== estado.evento.erro) {
      return { data: [], error: null };
    }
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
    upsert: (v: unknown) => {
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
    rpc: async (nome: string, args?: unknown) => {
      estado.rpcs.push(nome);
      if (nome === "brizu_cadastro_da_stripe_nao_gravado") estado.naoGravado = args;
      if (nome === "brizu_falta_parada_ha") {
        // relógio do "banco": parada há pelo menos _segundos desde atualizadoEm
        const segundos = (args as { _segundos: number })._segundos;
        return {
          data: Date.now() - Date.parse(estado.atualizadoEm) >= segundos * 1000,
          error: null,
        };
      }
      if (nome === "dz23_plan_state") return { data: [{ access: "FULL" }], error: null };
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
  const { chargeNoShowEvent } = await import("@/lib/financeiro/revenue-charges.functions");
  return (chargeNoShowEvent as unknown as Fn)({ data: { eventId: EVENTO }, context: contexto() });
};

// carrega os módulos antes: dois import() dinâmicos do mesmo módulo simulado ao
// mesmo tempo (o teste de concorrência) podiam pegar o módulo real
beforeAll(async () => {
  await import("@/integrations/supabase/client.server");
  await import("@/lib/financeiro/stripe.server");
  await import("@/lib/financeiro/revenue-charges.functions");
  // importar sob carga (CI de outras sessões) passa de 10 s: sem prazo maior,
  // o vitest pula o arquivo inteiro em silêncio ("skipped")
}, 120_000);

beforeEach(() => {
  estado.gerencia = false;
  estado.stripe.mockClear();
  estado.chaves = [];
  estado.gravacoes = [];
  estado.rpcs = [];
  estado.naoGravado = null;
  estado.evento = { status: "registered", erro: null };
  estado.erroPI = null;
  estado.falhaAoGravarCobranca = false;
  estado.statusPI = "succeeded";
  estado.lojaDoCliente = LOJA;
  estado.statusPIAnterior = "requires_payment_method";
  estado.piAnterior = null;
  estado.falhaFinanceiro = false;
  estado.receitaNoRazao = false;
  estado.falhaTentativa = false;
  estado.paramsPI = null;
  estado.falhaPM = null;
  estado.atualizadoEm = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  estado.pisDaFalta = [];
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
    const m = await import("@/lib/financeiro/revenue-charges.functions");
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
    const { setupClientPaymentMethod } = await import("@/lib/financeiro/revenue-charges.functions");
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

  it("a conferência na Stripe resolveu a falta durante a cobrança: não lança a receita de novo", async () => {
    let soltar!: () => void;
    estado.segurarPI = new Promise<void>((r) => (soltar = r));
    const a = cobrar();
    await vi.waitFor(() => expect(estado.chaves).toHaveLength(1));
    // o cron conferiu na Stripe e já gravou 'paid' com ESTE PaymentIntent (e a receita dele)
    estado.evento.status = "paid";
    estado.piAnterior = "payment_1";
    soltar();
    expect(await a).toMatchObject({ codigo: "JA_CONFERIDA" });
    expect(estado.gravacoes.filter((g) => g.tabela === "finance_entries")).toHaveLength(0);
    expect(estado.evento.status).toBe("paid");
  });

  it("falta 'failed' sem PaymentIntent gravado, mas a Stripe tem cobrança dela: não cobra de novo", async () => {
    estado.evento.status = "failed";
    estado.pisDaFalta = [
      { id: "pi_tardio", status: "succeeded", metadata: { dz23_event_id: EVENTO } },
    ];
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_ANTERIOR_EM_ABERTO" });
    expect(estado.chaves).toEqual([]);
    // e a falta não fica sem saída: volta para conferência com a tentativa achada
    expect(estado.evento.status).toBe("pending");
    expect(estado.evento.erro).toMatch(/reaberta antes de cobrar de novo/);
    // tentativas recusadas de vez não impedem
    estado.evento.status = "failed";
    estado.pisDaFalta = [
      { id: "pi_recusado", status: "requires_payment_method", metadata: { dz23_event_id: EVENTO } },
    ];
    expect(await cobrar()).toMatchObject({ ok: true });
  });

  it("a conferência liberou a falta enquanto a cobrança estava em voo: a cobrança tardia a reabre", async () => {
    let soltar!: () => void;
    estado.segurarPI = new Promise<void>((r) => (soltar = r));
    const a = cobrar();
    await vi.waitFor(() => expect(estado.chaves).toHaveLength(1));
    // o cron não achou nada e liberou a falta
    estado.evento.status = "failed";
    estado.evento.erro =
      "conferido na Stripe em 2026-12-01T10:00:00Z: nenhuma cobrança encontrada; nada cobrado";
    soltar();
    expect(await a).toMatchObject({ codigo: "COBRANCA_TARDIA_EM_CONFERENCIA" });
    expect(estado.evento.status).toBe("pending");
    expect(estado.gravacoes.filter((g) => g.tabela === "finance_entries")).toHaveLength(0);
  });

  it("falta 'failed' mudada há menos de 1 hora: espera antes de cobrar de novo", async () => {
    estado.evento.status = "failed";
    estado.atualizadoEm = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(await cobrar()).toMatchObject({ codigo: "AGUARDAR_PARA_COBRAR" });
    expect(estado.chaves).toEqual([]);
  });

  it("customer trocado e a busca da Stripe ainda vazia: a espera de 1 hora segura a nova cobrança", async () => {
    // a conferência acabou de liberar a falta; a cobrança tardia ainda não aparece
    estado.evento.status = "failed";
    estado.evento.erro =
      "conferido na Stripe em 2026-12-01T10:00:00Z: nenhuma cobrança encontrada; nada cobrado";
    estado.atualizadoEm = new Date(Date.now() - 60 * 1000).toISOString();
    estado.pisDaFalta = [];
    expect(await cobrar()).toMatchObject({ codigo: "AGUARDAR_PARA_COBRAR" });
    expect(estado.chaves).toEqual([]);
  });

  it("a conferência marcou cobrança dupla durante a cobrança: a gravação final não apaga a marca", async () => {
    let soltar!: () => void;
    estado.segurarPI = new Promise<void>((r) => (soltar = r));
    const a = cobrar();
    await vi.waitFor(() => expect(estado.chaves).toHaveLength(1));
    // o botão "Conferir na Stripe" achou duas cobranças e marcou (segue pending)
    estado.evento.erro =
      "conferido em x: MAIS DE UMA cobrança confirmada; estornar a sobra e conferir manualmente";
    soltar();
    expect(await a).toMatchObject({ codigo: "JA_CONFERIDA" });
    expect(estado.evento.status).toBe("pending");
    expect(estado.evento.erro).toMatch(/MAIS DE UMA/);
    expect(estado.gravacoes.filter((g) => g.tabela === "finance_entries")).toHaveLength(0);
  });

  it("Stripe fora do ar na pré-verificação do cartão: segue 'pending' (não libera) e não cobra", async () => {
    estado.falhaPM = { type: "StripeConnectionError" };
    expect(await cobrar()).toMatchObject({ codigo: "TENTAR_DE_NOVO" });
    expect(estado.evento.status).toBe("pending");
    expect(estado.chaves).toEqual([]);
  });

  it("pré-verificação com 401/403/408/409: NÃO libera (resultado incerto, segue 'pending')", async () => {
    for (const falha of [
      { type: "StripeAuthenticationError", statusCode: 401 },
      { type: "StripePermissionError", statusCode: 403 },
      { type: "StripeAPIError", statusCode: 408 },
      { type: "StripeIdempotencyError", statusCode: 409 },
    ]) {
      estado.evento.status = "registered";
      estado.falhaPM = falha;
      expect(await cobrar(), falha.type).toMatchObject({ codigo: "TENTAR_DE_NOVO" });
      expect(estado.evento.status, falha.type).toBe("pending");
      expect(estado.chaves, falha.type).toEqual([]);
    }
  });

  it("falta liberada pela conferência e pré-verificação recusa: a marca de liberação é preservada", async () => {
    const liberacao =
      "conferido na Stripe em 2026-12-01T10:00:00Z: nenhuma cobrança encontrada; nada cobrado";
    estado.evento.status = "failed";
    estado.evento.erro = liberacao;
    estado.falhaPM = { type: "StripeInvalidRequestError", statusCode: 404 };
    expect(await cobrar()).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.evento.status).toBe("failed");
    expect(estado.evento.erro).toBe(liberacao);
  });

  it("cartão inexistente na Stripe (4xx) na pré-verificação: libera ('failed')", async () => {
    estado.falhaPM = { type: "StripeInvalidRequestError", statusCode: 404 };
    expect(await cobrar()).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.evento.status).toBe("failed");
    expect(estado.chaves).toEqual([]);
  });

  it("resultado incerto depois de a conferência pagar a falta: não apaga a marca dela", async () => {
    let soltar!: () => void;
    estado.segurarPI = new Promise<void>((r) => (soltar = r));
    estado.erroPI = { type: "StripeConnectionError" };
    const a = cobrar();
    await vi.waitFor(() => expect(estado.chaves).toHaveLength(1));
    // a conferência achou o PaymentIntent confirmado e gravou 'paid' + marca
    estado.evento.status = "paid";
    estado.evento.erro = "receita a lançar no razão (pi_x)";
    soltar();
    expect(await a).toMatchObject({ codigo: "COBRANCA_INCERTA" });
    expect(estado.evento.erro).toBe("receita a lançar no razão (pi_x)");
    expect(estado.evento.status).toBe("paid");
  });

  it("conferência pagou com OUTRO PaymentIntent e este também foi confirmado: avisa cobrança dupla", async () => {
    let soltar!: () => void;
    estado.segurarPI = new Promise<void>((r) => (soltar = r));
    const a = cobrar();
    await vi.waitFor(() => expect(estado.chaves).toHaveLength(1));
    estado.evento.status = "paid";
    // a receita da conferência ainda esperava o razão: a revisão é ANEXADA
    estado.evento.erro = "receita a lançar no razão (pi_da_conferencia)";
    estado.piAnterior = "pi_da_conferencia";
    soltar();
    expect(await a).toMatchObject({ codigo: "COBRANCA_DUPLA" });
    expect(estado.evento.erro).toMatch(
      /^receita a lançar no razão \(pi_da_conferencia\) \| revisão manual: segunda cobrança payment_1/,
    );
    expect(estado.gravacoes.filter((g) => g.tabela === "finance_entries")).toHaveLength(0);
  });

  it("falta recém-registrada ('registered', mudada agora): a PRIMEIRA cobrança é imediata", async () => {
    // registrarFalta cria a falta como 'registered' (revenue-protection.functions.ts);
    // a espera de 1 hora só vale para 'failed' (depois de uma tentativa)
    estado.evento.status = "registered";
    estado.atualizadoEm = new Date().toISOString();
    expect(await cobrar()).toMatchObject({ ok: true });
    expect(estado.chaves).toHaveLength(1);
    expect(estado.rpcs).not.toContain("brizu_falta_parada_ha");
  });

  it("o PaymentIntent é criado com a metadata da falta (a conferência acha por ela)", async () => {
    expect(await cobrar()).toMatchObject({ ok: true });
    expect(estado.paramsPI).toMatchObject({
      metadata: { dz23_event_id: EVENTO, dz23_shop_id: LOJA, dz23_client_id: CLIENTE },
    });
  });

  it("falta 'failed' com PaymentIntent gravado que sumiu da Stripe: não trava a nova cobrança", async () => {
    estado.evento.status = "failed";
    estado.piAnterior = "pi_sumiu";
    estado.statusPIAnterior = "sumiu";
    expect(await cobrar()).toMatchObject({ ok: true });
    expect(estado.chaves).toHaveLength(1);
  });

  it("a tentativa é registrada ANTES da Stripe; sem o registro, não cobra", async () => {
    expect(await cobrar()).toMatchObject({ ok: true });
    const registro = estado.gravacoes.find((g) => g.tabela === "brizu_tentativas_cobranca_falta");
    expect(registro?.valores).toMatchObject({ event_id: EVENTO, customer_id: "cus_1" });

    estado.evento.status = "registered";
    estado.chaves = [];
    estado.falhaTentativa = true;
    expect(await cobrar()).toMatchObject({ codigo: "TENTAR_DE_NOVO" });
    expect(estado.chaves).toEqual([]);
    // volta ao estado de antes da reserva (nada foi cobrado)
    expect(estado.evento.status).toBe("registered");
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
    // a marca "receita a lançar" fica no evento para o cron retomar
    expect(estado.evento.erro).toMatch(/receita a lançar no razão \(payment_1\)/);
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

  it("408, 409, credencial e permissão NÃO liberam: resultado incerto, segue 'pending'", async () => {
    for (const erro of [
      { type: "StripeAPIError", statusCode: 408, message: "timeout" },
      { type: "StripeIdempotencyError", statusCode: 409, message: "conflito" },
      { type: "StripeAuthenticationError", statusCode: 401, message: "chave recusada" },
      { type: "StripePermissionError", statusCode: 403, message: "sem permissão" },
    ]) {
      estado.evento.status = "registered";
      estado.erroPI = erro;
      expect(await cobrar(), erro.type).toMatchObject({ codigo: "COBRANCA_INCERTA" });
      expect(estado.evento.status, erro.type).toBe("pending");
    }
  });

  it("429 (limite) da Stripe NÃO libera: resultado incerto, segue 'pending' para a conferência", async () => {
    estado.erroPI = { type: "StripeRateLimitError", statusCode: 429, message: "limite" };
    expect(await cobrar()).toMatchObject({ codigo: "COBRANCA_INCERTA" });
    expect(estado.evento.status).toBe("pending");
  });

  it("recusa definitiva depois de a conferência pagar a falta: não força 'failed' por cima", async () => {
    let soltar!: () => void;
    estado.segurarPI = new Promise<void>((r) => (soltar = r));
    estado.erroPI = { type: "StripeCardError", message: "cartão recusado" };
    const a = cobrar();
    await vi.waitFor(() => expect(estado.chaves).toHaveLength(1));
    estado.evento.status = "paid";
    estado.evento.erro = "receita a lançar no razão (pi_x)";
    soltar();
    expect(await a).toMatchObject({ codigo: "JA_CONFERIDA" });
    expect(estado.evento.status).toBe("paid");
    expect(estado.evento.erro).toBe("receita a lançar no razão (pi_x)");
  });

  it("recusa definitiva da Stripe (4xx, credencial): 'failed' e pode tentar de novo", async () => {
    for (const erro of [
      { type: "StripeInvalidRequestError", statusCode: 400, message: "cliente inexistente" },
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
    const { attachClientPaymentMethod } =
      await import("@/lib/financeiro/revenue-charges.functions");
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
    const { setupClientPaymentMethod } = await import("@/lib/financeiro/revenue-charges.functions");
    const r = await (setupClientPaymentMethod as unknown as Fn)({
      data: { clientId: CLIENTE },
      context: contexto(),
    });
    expect(r).toMatchObject({ codigo: "CADASTRO_NAO_CONFERE" });
    expect(estado.stripe).not.toHaveBeenCalledWith("setup");
  });

  it("ATAQUE: customer criado e não gravado: não abre o SetupIntent nem fica sem quem o apague", async () => {
    estado.semCustomer = true;
    estado.falhaAoGravarCustomer = true;
    const { setupClientPaymentMethod } = await import("@/lib/financeiro/revenue-charges.functions");
    const r = await (setupClientPaymentMethod as unknown as Fn)({
      data: { clientId: CLIENTE },
      context: contexto(),
    });
    expect(r).toMatchObject({ error: expect.stringContaining("Não deu para salvar") });
    expect(estado.stripe).toHaveBeenCalledWith("customer");
    expect(estado.stripe).not.toHaveBeenCalledWith("setup");
    expect(estado.naoGravado).toEqual({
      _client_id: CLIENTE,
      _shop_id: LOJA,
      _customer: "customer_1",
    });
  });
});
