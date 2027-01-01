/**
 * B11.4 — rota pública de pagamento do agendamento, por COMPORTAMENTO: o POST
 * real com o token, mock único do Supabase (C11) e a cobrança da B11.1 simulada
 * só na fronteira (o que ela RECEBE prova quem a rota acha que pediu).
 *
 * Acesso cruzado: o solicitante sai SÓ do token (campos a mais no corpo são
 * ignorados); token vencido, adulterado ou de outra chave = 401 sem chamar nada;
 * a situação só é lida se o agendamento ainda for da loja e do cliente do token.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Handler = (c: { request: Request }) => Promise<Response>;
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  rotas: {} as Record<string, { GET?: Handler; POST?: Handler }>,
  cobranca: vi.fn(),
  fabrica: vi.fn(),
  limite: vi.fn(),
  vendaLiberada: true,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute:
    (caminho: string) => (opcoes: { server: { handlers: { GET?: Handler; POST?: Handler } } }) => {
      estado.rotas[caminho] = opcoes.server.handlers;
      return opcoes;
    },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: (...a: unknown[]) => estado.limite(...a),
  getClientIp: () => "192.0.2.10",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/financeiro/cobranca-cliente.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/cobranca-cliente.server")>()),
  cobrancaDoAgendamento: (...a: unknown[]) => estado.cobranca(...a),
}));
vi.mock("@/lib/financeiro/payments.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/payments.server")>()),
  clienteStripeDaPlataforma: () => estado.fabrica(),
}));
vi.mock("@/lib/infra/marketplace-analytics.server", () => ({ recordCompletedBooking: vi.fn() }));

const LOJA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_LOJA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CLIENTE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AG = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const OUTRO_AG = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SERVICO = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function montar(extra: Record<string, Array<Record<string, unknown>>> = {}) {
  estado.sb = makeSupabaseMock(
    {
      appointments: [
        { id: AG, shop_id: LOJA, client_id: CLIENTE },
        { id: OUTRO_AG, shop_id: OUTRA_LOJA, client_id: CLIENTE },
      ],
      customer_payments: [],
      tenant_payment_accounts: [],
      services: [
        {
          id: SERVICO,
          shop_id: LOJA,
          price: 80,
          active: true,
          public_visible: true,
          professional_services: [],
        },
      ],
      ...extra,
    },
    {
      gravar: true,
      rpc: {
        brizu_soltar_reserva_sem_cobranca: soltarNoBanco,
        brizu_venda_online_liberada: () => ({ data: estado.vendaLiberada, error: null }),
      },
    },
  );
}

/**
 * A regra da RPC brizu_soltar_reserva_sem_cobranca (a mesma do SQL, conferida em
 * supabase/verificacoes/agendamento-web-com-reserva.sql) sobre as tabelas do mock.
 */
const TERMINAIS = ["FAILED", "EXPIRED", "CANCELLED", "REFUNDED"];
function soltarNoBanco(args: unknown) {
  const a = args as { _appointment_id: string; _shop_id: string; _client_id: string };
  const t = estado.sb!.tabelas;
  const ag = (t.appointments as Array<Record<string, unknown>>).find(
    (x) => x.id === a._appointment_id && x.shop_id === a._shop_id && x.client_id === a._client_id,
  );
  if (!ag) return "inexistente";
  const voo = (t.customer_payments as Array<Record<string, unknown>>).some(
    (p) =>
      p.appointment_id === a._appointment_id &&
      p.provider === "STRIPE" &&
      !TERMINAIS.includes(p.status as string),
  );
  if (voo) return "rodada_em_voo";
  if (ag.status !== "pending" || ag.payment_hold_until == null) return "sem_reserva";
  ag.payment_hold_until = null;
  return "solta";
}

async function token(
  posse = { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE },
  agora?: number,
) {
  const { emitirTokenDoAgendamento } = await import("@/lib/quest/token-agendamento.server");
  return emitirTokenDoAgendamento(posse, agora);
}

async function post(corpo: unknown) {
  await import("@/routes/api/public/agendamento-pagamento");
  return estado.rotas["/api/public/agendamento-pagamento"].POST!({
    request: new Request("https://x.invalid/api/public/agendamento-pagamento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    }),
  });
}

async function get(q: string) {
  await import("@/routes/api/public/agendamento-pagamento");
  return estado.rotas["/api/public/agendamento-pagamento"].GET!({
    request: new Request(`https://x.invalid/api/public/agendamento-pagamento?${q}`),
  });
}

// A primeira importação da rota (e de tudo o que ela puxa) leva vários segundos
// num contêiner carregado: feita aqui, com prazo próprio, ela não estoura o 5 s
// do primeiro teste — cujo atraso fazia a chamada dele vazar para o teste seguinte.
// O ambiente de teste é definido ANTES de importar, na mesma ordem de quando a
// importação acontecia dentro do teste (hoje nenhum desses módulos lê o env no
// topo, mas a ordem fica garantida se algum passar a ler).
beforeAll(async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-servico-de-teste";
  await import("@/routes/api/public/agendamento-pagamento");
  await import("@/routes/api/public/booking");
  await import("@/lib/financeiro/pagamento-agendamento.server");
  await import("@/lib/quest/token-agendamento.server");
}, 30_000); // sob carga (load ~11) a importação levou 8,3 s; 30 s ainda pega import travado

beforeEach(() => {
  vi.clearAllMocks();
  estado.vendaLiberada = true;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-servico-de-teste";
  estado.limite.mockResolvedValue({ allowed: true });
  estado.fabrica.mockReturnValue({ checkout: {} });
  estado.cobranca.mockResolvedValue({
    tipo: "checkout",
    url: "https://checkout.stripe.com/c/pay/cs_1",
    pagamentoId: "99999999-9999-4999-8999-999999999999",
    valorCentavos: 8000,
  });
  montar();
});

describe("B11.4 — pagar com o token", () => {
  it("o solicitante sai do TOKEN; campos no corpo são ignorados", async () => {
    const r = await post({
      token: await token(),
      acao: "pagar",
      // tentativa de apontar outro agendamento/loja pelo corpo
      agendamentoId: OUTRO_AG,
      lojaId: OUTRA_LOJA,
      clienteId: "00000000-0000-4000-8000-000000000000",
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, data: { tipo: "checkout" } });
    expect(estado.cobranca).toHaveBeenCalledTimes(1);
    const [agendamento, solicitante] = estado.cobranca.mock.calls[0];
    expect(agendamento).toBe(AG);
    expect(solicitante).toEqual({ lojaId: LOJA, clienteId: CLIENTE });
  });

  it.each([
    ["vencido", async () => token(undefined, Date.now() - 3 * 60 * 60 * 1000)],
    [
      "adulterado (outro agendamento nos dados)",
      async () => {
        const [v, d, s] = (await token()).split(".");
        const o = JSON.parse(Buffer.from(d, "base64url").toString());
        o.a = OUTRO_AG;
        return [v, Buffer.from(JSON.stringify(o)).toString("base64url"), s].join(".");
      },
    ],
    [
      "de outra chave de servidor",
      async () => {
        const t = await token();
        process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-trocada";
        return t;
      },
    ],
    ["lixo", async () => "v1.lixo.lixo"],
  ])("token %s: 401 e nada é chamado", async (_n, fazer) => {
    const t = await fazer();
    const r = await post({ token: t, acao: "pagar" });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ ok: false, code: "TOKEN_INVALIDO" });
    expect(estado.cobranca).not.toHaveBeenCalled();
    expect(estado.fabrica).not.toHaveBeenCalled();
  });

  it("token de OUTRO agendamento só alcança o agendamento dele", async () => {
    const r = await post({
      token: await token({ agendamentoId: OUTRO_AG, lojaId: OUTRA_LOJA, clienteId: CLIENTE }),
      acao: "pagar",
    });
    expect(r.status).toBe(200);
    // exatamente uma cobrança: uma chamada vazada de outro teste vira falha clara aqui
    expect(estado.cobranca).toHaveBeenCalledTimes(1);
    expect(estado.cobranca.mock.calls[0][0]).toBe(OUTRO_AG);
    expect(estado.cobranca.mock.calls[0][1]).toEqual({ lojaId: OUTRA_LOJA, clienteId: CLIENTE });
  });

  it("Stripe de produção bloqueada fora de produção: devolve o motivo, sem erro", async () => {
    estado.cobranca.mockResolvedValue({
      tipo: "indisponivel",
      motivo: "stripe_producao_bloqueada",
    });
    const r = await post({ token: await token(), acao: "pagar" });
    expect(await r.json()).toEqual({
      ok: true,
      data: { tipo: "indisponivel", motivo: "stripe_producao_bloqueada" },
    });
  });

  it("'já pago' separa pago de Pix aguardando (nunca diz pago para o Pix pendente)", async () => {
    estado.cobranca.mockResolvedValue({ tipo: "ja_pago" });
    montar({
      customer_payments: [
        { shop_id: LOJA, appointment_id: AG, provider: "STRIPE", status: "PROCESSING" },
      ],
    });
    expect(await (await post({ token: await token(), acao: "pagar" })).json()).toMatchObject({
      data: { tipo: "ja_pago", situacao: "aguardando" },
    });
    montar({
      customer_payments: [
        { shop_id: LOJA, appointment_id: AG, provider: "STRIPE", status: "PAID" },
      ],
    });
    expect(await (await post({ token: await token(), acao: "pagar" })).json()).toMatchObject({
      data: { tipo: "ja_pago", situacao: "pago" },
    });
  });

  it("falha da cobrança vira 'tente de novo' (200), sem vazar o erro", async () => {
    estado.cobranca.mockRejectedValue(new Error("stripe caiu"));
    const r = await post({ token: await token(), acao: "pagar" });
    expect(await r.json()).toEqual({
      ok: true,
      data: { tipo: "indisponivel", motivo: "tentar_de_novo" },
    });
  });

  it("corpo inválido: 400; limite estourado: 429", async () => {
    expect((await post({ acao: "pagar" })).status).toBe(400);
    expect((await post({ token: await token(), acao: "apagar" })).status).toBe(400);
    estado.limite.mockResolvedValue({ allowed: false, retryAfter: 60 });
    expect((await post({ token: await token(), acao: "pagar" })).status).toBe(429);
  });
});

describe("comprovante do convidado (acao: comprovante)", () => {
  const COMPROVANTE = { numero: "A1B2C3D4", estado: "pago" };
  function comRpc(retorno: { data: unknown; error: unknown }) {
    const rpc = vi.fn().mockResolvedValue(retorno);
    estado.sb = makeSupabaseMock(
      { appointments: [{ id: AG, shop_id: LOJA, client_id: CLIENTE }], customer_payments: [] },
      { gravar: true, rpc: { brizu_comprovante_do_convidado: rpc } },
    );
    return rpc;
  }

  it("loja e ficha saem do TOKEN; o corpo não decide nada", async () => {
    const rpc = comRpc({ data: COMPROVANTE, error: null });
    const r = await post({
      token: await token(),
      acao: "comprovante",
      agendamentoId: OUTRO_AG,
      lojaId: OUTRA_LOJA,
      clienteId: "00000000-0000-4000-8000-000000000000",
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, data: { comprovante: COMPROVANTE } });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]![0]).toEqual({
      _appointment_id: AG,
      _shop_id: LOJA,
      _client_id: CLIENTE,
    });
  });

  it("sem comprovante (o banco devolve nulo): { comprovante: null }", async () => {
    comRpc({ data: null, error: null });
    const r = await post({ token: await token(), acao: "comprovante" });
    expect(await r.json()).toEqual({ ok: true, data: { comprovante: null } });
  });

  it.each([
    ["vencido", async () => token(undefined, Date.now() - 3 * 60 * 60 * 1000)],
    ["lixo", async () => "v1.lixo.assinatura-falsa"],
  ])("token %s: 401 e o banco nem é chamado", async (_nome, fazer) => {
    const rpc = comRpc({ data: COMPROVANTE, error: null });
    const r = await post({ token: await fazer(), acao: "comprovante" });
    expect(r.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("erro do banco: 503 (tentar de novo), nunca 'sem comprovante'", async () => {
    comRpc({ data: null, error: { message: "boom" } });
    const r = await post({ token: await token(), acao: "comprovante" });
    expect(r.status).toBe(503);
  });

  it("tem contador próprio (por IP), nem o das consultas nem o de abrir o Checkout", async () => {
    comRpc({ data: COMPROVANTE, error: null });
    await post({ token: await token(), acao: "comprovante" });
    expect(estado.limite.mock.calls[0]![0]).toMatch(/^agendamento_pagamento_comprovante:/);
  });

  it("limite estourado: 429 sem chamar o banco", async () => {
    const rpc = comRpc({ data: COMPROVANTE, error: null });
    estado.limite.mockResolvedValue({ allowed: false, retryAfter: 30 });
    const r = await post({ token: await token(), acao: "comprovante" });
    expect(r.status).toBe(429);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("B11.4 — consultar a situação", () => {
  it.each([
    [["PAID"], "pago"],
    [["PROCESSING"], "aguardando"],
    [["REFUNDED"], "estornado"],
    [["CHARGEBACK"], "contestado"],
    [["PAID", "CHARGEBACK"], "contestado"],
    // a MESMA regra do painel: entre dinheiro recebido, vale o mais recente
    [["CHARGEBACK", "PAID"], "pago"],
    [["PENDING", "EXPIRED"], "pendente"],
    [[], "sem_cobranca"],
  ])("%j -> %s", async (status, esperado) => {
    montar({
      // a ordem da lista é a ordem no tempo (a última é a mais recente)
      customer_payments: (status as string[]).map((s, i) => ({
        shop_id: LOJA,
        appointment_id: AG,
        provider: "STRIPE",
        status: s,
        amount_cents: 1000,
        method: "CARD",
        created_at: `2026-11-28T10:0${i}:00Z`,
      })),
    });
    const r = await post({ token: await token(), acao: "consultar" });
    expect((await r.json()).data).toMatchObject({ situacao: esperado, reservadoAte: null });
    expect(estado.cobranca).not.toHaveBeenCalled();
  });

  it("agendamento que já não é da loja/cliente do token: nada é revelado", async () => {
    montar({
      appointments: [{ id: AG, shop_id: OUTRA_LOJA, client_id: CLIENTE }],
      customer_payments: [
        { shop_id: LOJA, appointment_id: AG, provider: "STRIPE", status: "PAID" },
      ],
    });
    const r = await post({ token: await token(), acao: "consultar" });
    expect((await r.json()).data).toMatchObject({
      situacao: "sem_cobranca",
      reservadoAte: null,
      nadaCobrado: false,
    });
  });

  // G6, item 8: o prazo da reserva é o do agendamento DO TOKEN (que a tela
  // escolhe pela chave ?p=), nunca o de outro agendamento do mesmo cliente
  const em = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
  it("reservadoAte é o payment_hold_until do agendamento do token, não o de outro", async () => {
    const meu = em(10);
    const outro = em(30);
    montar({
      appointments: [
        { id: AG, shop_id: LOJA, client_id: CLIENTE, status: "pending", payment_hold_until: meu },
        {
          id: OUTRO_AG,
          shop_id: OUTRA_LOJA,
          client_id: CLIENTE,
          status: "pending",
          payment_hold_until: outro,
        },
      ],
    });
    const r1 = await post({ token: await token(), acao: "consultar" });
    expect((await r1.json()).data).toMatchObject({ reservadoAte: meu, nadaCobrado: false });
    const r2 = await post({
      token: await token({ agendamentoId: OUTRO_AG, lojaId: OUTRA_LOJA, clienteId: CLIENTE }),
      acao: "consultar",
    });
    expect((await r2.json()).data).toMatchObject({ reservadoAte: outro, nadaCobrado: false });
  });

  it.each([
    ["agendamento confirmado", { status: "confirmed", payment_hold_until: em(10) }, []],
    ["sem reserva gravada", { status: "pending", payment_hold_until: null }, []],
    [
      "já pago (o prazo não interessa mais)",
      { status: "pending", payment_hold_until: em(10) },
      [{ shop_id: LOJA, appointment_id: AG, provider: "STRIPE", status: "PAID" }],
    ],
  ])("%s: reservadoAte null", async (_nome, campos, pagamentos) => {
    montar({
      appointments: [{ id: AG, shop_id: LOJA, client_id: CLIENTE, ...campos }],
      customer_payments: pagamentos as Array<Record<string, unknown>>,
    });
    const r = await post({ token: await token(), acao: "consultar" });
    expect((await r.json()).data.reservadoAte).toBeNull();
  });

  it("reserva vencida volta o prazo (a tela diz que acabou, sem prometer reserva)", async () => {
    const vencida = em(-1);
    montar({
      appointments: [
        {
          id: AG,
          shop_id: LOJA,
          client_id: CLIENTE,
          status: "pending",
          payment_hold_until: vencida,
        },
      ],
    });
    const r = await post({ token: await token(), acao: "consultar" });
    expect((await r.json()).data.reservadoAte).toBe(vencida);
  });

  const liberado = (cancelado: string) => ({
    id: AG,
    shop_id: LOJA,
    client_id: CLIENTE,
    status: "canceled",
    payment_hold_until: null,
    cancellation_reason: "pagamento_online_nao_concluido",
    cancelled_at: cancelado,
  });

  it.each([
    ["sem rodada nenhuma", [], true],
    ["rodada expirada", ["EXPIRED"], true],
    ["rodada ainda aberta", ["PENDING"], false],
  ])(
    "horário já solto (%s): volta o prazo e diz se algo foi cobrado",
    async (_n, rodadas, nada) => {
      const cancelado = em(-2);
      montar({
        appointments: [liberado(cancelado)],
        customer_payments: rodadas.map((status) => ({
          shop_id: LOJA,
          appointment_id: AG,
          provider: "STRIPE",
          status,
          amount_cents: 1000,
          method: "PIX",
          created_at: "2026-11-28T10:00:00Z",
        })),
      });
      const r = await post({ token: await token(), acao: "consultar" });
      expect((await r.json()).data).toMatchObject({ reservadoAte: cancelado, nadaCobrado: nada });
    },
  );

  it("agendamento de outra loja que a do token: nenhum prazo revelado", async () => {
    montar({
      appointments: [
        {
          id: AG,
          shop_id: OUTRA_LOJA,
          client_id: CLIENTE,
          status: "pending",
          payment_hold_until: em(10),
        },
      ],
    });
    const r = await post({ token: await token(), acao: "consultar" });
    expect((await r.json()).data.reservadoAte).toBeNull();
  });
});

describe("B11.4 — previsão pública e cobrança após agendar", () => {
  it("previsão: só cobra online com conta ativa, meio e política", async () => {
    montar({
      tenant_payment_accounts: [
        {
          shop_id: LOJA,
          stripe_status: "ACTIVE",
          card_enabled: true,
          pix_enabled: true,
          policy_type: "DEPOSIT",
          deposit_type: "PERCENTAGE",
          deposit_value: 50,
        },
      ],
    });
    const r = await get(`loja=${LOJA}&servico=${SERVICO}`);
    expect(await r.json()).toEqual({
      ok: true,
      data: { cobraOnline: true, valorCentavos: 4000, meios: ["card", "pix"] },
    });
    // termos vencidos (20261124003533): não promete pagamento online
    estado.vendaLiberada = false;
    expect((await (await get(`loja=${LOJA}&servico=${SERVICO}`)).json()).data.cobraOnline).toBe(
      false,
    );
    estado.vendaLiberada = true;
    // serviço de outra loja não revela nada
    const r2 = await get(`loja=${OUTRA_LOJA}&servico=${SERVICO}`);
    expect((await r2.json()).data.cobraOnline).toBe(false);
    expect((await get("loja=x&servico=y")).status).toBe(400);
  });

  it("loja sem política de cobrança: 'sem cobrança' sem tocar na Stripe", async () => {
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    const fabrica = vi.fn();
    expect(
      await cobrancaAposAgendar(
        { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE, expiraEm: 0 },
        fabrica,
      ),
    ).toEqual({ tipo: "sem_cobranca" });
    expect(estado.cobranca).not.toHaveBeenCalled();
    expect(fabrica).not.toHaveBeenCalled();
  });

  it("loja com política: abre a cobrança (que grava a reserva antes da Stripe)", async () => {
    montar({ tenant_payment_accounts: [{ shop_id: LOJA, policy_type: "FULL" }] });
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    const r = await cobrancaAposAgendar(
      { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE, expiraEm: 0 },
      () => ({ checkout: {} }) as never,
    );
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(estado.cobranca).toHaveBeenCalledTimes(1);
    expect(estado.cobranca.mock.calls[0].slice(0, 2)).toEqual([
      AG,
      { lojaId: LOJA, clienteId: CLIENTE },
    ]);
  });
});

describe("B11.4 — a rota de agendamento devolve a prova de posse", () => {
  const corpo = {
    shop_id: LOJA,
    professional_id: "12121212-1212-4212-8212-121212121212",
    service_id: SERVICO,
    starts_at: "2030-01-02T12:00:00Z",
    ends_at: "2030-01-02T13:00:00Z",
    guest: { name: "Cliente QA", phone: "11999990000" },
  };
  async function agendar() {
    process.env.TURNSTILE_DESLIGADO = "1";
    await import("@/routes/api/public/booking");
    return estado.rotas["/api/public/booking"].POST!({
      request: new Request("https://x.invalid/api/public/booking", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "qa-booking-1234" },
        body: JSON.stringify(corpo),
      }),
    });
  }
  function montarAgendamento(politica: string | null) {
    estado.sb = makeSupabaseMock(
      {
        shops: [{ id: LOJA, business_type: "barbearia" }],
        tenant_payment_accounts: politica ? [{ shop_id: LOJA, policy_type: politica }] : [],
        appointments: [],
      },
      {
        rpc: {
          // só a versão web existe no mock: chamar a original daria 502
          book_appointment_guest_com_reserva: () => [
            { ok: true, appointment_id: AG, client_id: CLIENTE, error: null },
          ],
          // agendamento sem reserva (o mock não grava): o banco responde sem_reserva
          brizu_soltar_reserva_sem_cobranca: () => "sem_reserva",
        },
      },
    );
  }

  it("token com a posse (agendamento, loja do pedido, cliente da RPC) e a cobrança aberta", async () => {
    montarAgendamento("FULL");
    const r = await agendar();
    expect(r.status).toBe(201);
    const j = (await r.json()) as { token: string; pagamento: { tipo: string } };
    const { lerTokenDoAgendamento } = await import("@/lib/quest/token-agendamento.server");
    expect(lerTokenDoAgendamento(j.token)).toMatchObject({
      agendamentoId: AG,
      lojaId: LOJA,
      clienteId: CLIENTE,
    });
    expect(j.pagamento).toMatchObject({ tipo: "checkout" });
    expect(estado.cobranca).toHaveBeenCalledTimes(1);
    expect(estado.cobranca.mock.calls[0].slice(0, 2)).toEqual([
      AG,
      { lojaId: LOJA, clienteId: CLIENTE },
    ]);
  });

  it("agenda pela RPC web, que grava a reserva na mesma transação", async () => {
    montarAgendamento("FULL");
    expect((await agendar()).status).toBe(201);
    // depois da reserva, o link para ver, remarcar ou cancelar (o mesmo dos lembretes)
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual([
      "brizu_conexao_da_prova",
      "book_appointment_guest_com_reserva",
      "brizu_criar_link_do_horario",
    ]);
    expect(estado.sb!.chamadasRpc[1].args).toMatchObject({
      _shop_id: LOJA,
      _service_id: SERVICO,
      _guest_name: "Cliente QA",
      _idempotency_key: "qa-booking-1234",
    });
    // nenhuma escrita de reserva pela rota (o fallback saiu)
    expect(estado.sb!.chamadas.filter((c) => c.tabela === "appointments")).toEqual([]);
  });

  it("RPC web ausente (deploy fora de ordem): falha fechada, sem cair na original", async () => {
    estado.sb = makeSupabaseMock(
      { shops: [{ id: LOJA, business_type: "barbearia" }], tenant_payment_accounts: [] },
      {
        rpc: {
          book_appointment_guest_com_reserva: () => ({
            data: null,
            error: { code: "PGRST202", message: "function not found" },
          }),
          book_appointment_guest: () => [
            { ok: true, appointment_id: AG, client_id: CLIENTE, error: null },
          ],
        },
      },
    );
    const r = await agendar();
    expect(r.status).toBe(502);
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual([
      "brizu_conexao_da_prova",
      "book_appointment_guest_com_reserva",
    ]);
  });

  it("conflito de ficha (só acontece com número sem conta): tenta de novo uma vez e a resposta é a de sempre", async () => {
    const reservar = async (respostas: { ok: boolean; error: string | null }[]) => {
      let n = 0;
      estado.sb = makeSupabaseMock(
        { shops: [{ id: LOJA, business_type: "barbearia" }], tenant_payment_accounts: [] },
        {
          rpc: {
            book_appointment_guest_com_reserva: () => {
              const r = respostas[Math.min(n++, respostas.length - 1)]!;
              return [{ ...r, appointment_id: r.ok ? AG : null, client_id: r.ok ? CLIENTE : null }];
            },
          },
        },
      );
      const r = await agendar();
      return { status: r.status, chamadas: n };
    };
    const conflito = { ok: false, error: "client_conflict" };
    const criou = { ok: true, error: null };
    const direto = await reservar([criou]);
    expect(direto.chamadas).toBe(1);
    expect(await reservar([conflito, criou])).toEqual({ status: direto.status, chamadas: 2 });
    // só uma repetição: conflito de novo vira recusa, sem laço
    expect(await reservar([conflito])).toEqual({ status: 409, chamadas: 2 });
  });

  it("o link do horário só volta na criação (e no replay da mesma chave); recusa nunca o devolve", async () => {
    for (const erro of ["slot_taken", "idempotency_key_reused"]) {
      estado.sb = makeSupabaseMock(
        { shops: [{ id: LOJA, business_type: "barbearia" }], tenant_payment_accounts: [] },
        {
          rpc: {
            book_appointment_guest_com_reserva: () => [
              { ok: false, appointment_id: null, client_id: null, error: erro },
            ],
          },
        },
      );
      const r = await agendar();
      expect(r.status).toBe(409);
      const texto = await r.text();
      expect(texto).not.toContain("link_do_horario");
      expect(texto).not.toContain("/horario#t=");
      // nenhum link é criado para pedido recusado
      expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual([
        "brizu_conexao_da_prova",
        "book_appointment_guest_com_reserva",
      ]);
    }
  });

  it("criação bem-sucedida: o link vai só no corpo da resposta, nunca no log", async () => {
    montarAgendamento("FULL");
    const { logger } = await import("@/lib/infra/logger");
    vi.mocked(logger.info).mockClear();
    vi.mocked(logger.warn).mockClear();
    const r = await agendar();
    expect(r.status).toBe(201);
    // o cabeçalho Location/Referer-Policy não carrega o link; o corpo é JSON
    expect(r.headers.get("location")).toBeNull();
    const registros = JSON.stringify([
      ...vi.mocked(logger.info).mock.calls,
      ...vi.mocked(logger.warn).mock.calls,
    ]);
    expect(registros).not.toContain("/horario#t=");
    expect(registros).not.toMatch(/token/i);
  });

  it("sem prova de posse (token não emitido): a reserva é solta e o cliente paga no local", async () => {
    montarAgendamento("FULL");
    const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const r = await agendar();
      expect(r.status).toBe(201);
      const j = (await r.json()) as { token: unknown; pagamento: unknown };
      expect(j.token).toBeNull();
      expect(j.pagamento).toBeNull();
      expect(estado.cobranca).not.toHaveBeenCalled();
      expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual([
        "brizu_conexao_da_prova",
        "book_appointment_guest_com_reserva",
        "brizu_soltar_reserva_sem_cobranca",
        "brizu_criar_link_do_horario",
      ]);
    } finally {
      process.env.SUPABASE_SERVICE_ROLE_KEY = chave;
    }
  });

  it("loja sem cobrança online: 'sem cobrança', sem Stripe", async () => {
    montarAgendamento(null);
    const j = (await (await agendar()).json()) as { token: string; pagamento: unknown };
    expect(j.pagamento).toEqual({ tipo: "sem_cobranca" });
    expect(typeof j.token).toBe("string");
    expect(estado.cobranca).not.toHaveBeenCalled();
    expect(estado.fabrica).not.toHaveBeenCalled();
  });

  it("Stripe pendurada: a resposta sai no prazo com o token e 'tente de novo'", async () => {
    montarAgendamento("FULL");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      estado.cobranca.mockImplementation(() => new Promise(() => {}));
      const resposta = agendar();
      const { PRAZO_DA_COBRANCA_MS } = await import("@/routes/api/public/booking");
      await vi.advanceTimersByTimeAsync(PRAZO_DA_COBRANCA_MS + 10);
      const r = await resposta;
      expect(r.status).toBe(201);
      const j = (await r.json()) as { token: string; pagamento: unknown };
      expect(typeof j.token).toBe("string");
      expect(j.pagamento).toEqual({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falha ao abrir a cobrança NÃO desfaz o agendamento (201, 'tente de novo')", async () => {
    montarAgendamento("FULL");
    estado.cobranca.mockRejectedValue(new Error("x"));
    const r = await agendar();
    expect(r.status).toBe(201);
    expect(((await r.json()) as { pagamento: unknown }).pagamento).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
  });
});

describe("B11.4 — limites e vitrine", () => {
  it("consultar e pagar têm limites separados (a espera pelo webhook não bloqueia pagar)", async () => {
    await post({ token: await token(), acao: "consultar" });
    await post({ token: await token(), acao: "pagar" });
    const chaves = estado.limite.mock.calls.map((c) => c[0] as string);
    expect(chaves[0]).toMatch(/^agendamento_pagamento_consulta:/);
    expect(estado.limite.mock.calls[0][1]).toBe(600);
    expect(chaves[1]).toMatch(/^agendamento_pagamento:/);
    expect(estado.limite.mock.calls[1][1]).toBe(30);
  });

  it("previsão não revela preço de serviço inativo ou fora da vitrine", async () => {
    const conta = {
      shop_id: LOJA,
      stripe_status: "ACTIVE",
      card_enabled: true,
      pix_enabled: false,
      policy_type: "FULL",
      deposit_type: null,
      deposit_value: null,
    };
    for (const servico of [
      {
        id: SERVICO,
        shop_id: LOJA,
        price: 80,
        active: false,
        public_visible: true,
        professional_services: [],
      },
      {
        id: SERVICO,
        shop_id: LOJA,
        price: 80,
        active: true,
        public_visible: false,
        professional_services: [],
      },
    ]) {
      montar({ tenant_payment_accounts: [conta], services: [servico] });
      const j = await (await get(`loja=${LOJA}&servico=${SERVICO}`)).json();
      expect(j.data.cobraOnline).toBe(false);
    }
    montar({
      tenant_payment_accounts: [conta],
      services: [
        {
          id: SERVICO,
          shop_id: LOJA,
          price: 80,
          active: true,
          public_visible: true,
          professional_services: [],
        },
      ],
    });
    expect((await (await get(`loja=${LOJA}&servico=${SERVICO}`)).json()).data).toEqual({
      cobraOnline: true,
      valorCentavos: 8000,
      meios: ["card"],
    });
  });

  it("previsão usa o preço próprio do profissional escolhido, o mesmo que a reserva grava", async () => {
    const PROFISSIONAL = "99999999-9999-4999-8999-999999999999";
    montar({
      tenant_payment_accounts: [LOJA, OUTRA_LOJA].map((shop_id) => ({
        shop_id,
        stripe_status: "ACTIVE",
        card_enabled: true,
        pix_enabled: false,
        policy_type: "FULL",
        deposit_type: null,
        deposit_value: null,
      })),
      services: [
        {
          id: SERVICO,
          shop_id: LOJA,
          price: 80,
          active: true,
          public_visible: true,
          professional_services: [{ shop_id: LOJA, professional_id: PROFISSIONAL, price: 120 }],
        },
      ],
    });
    const valor = async (busca: string) =>
      (await (await get(`loja=${LOJA}&servico=${SERVICO}${busca}`)).json()).data.valorCentavos;
    expect(await valor(`&profissional=${PROFISSIONAL}`)).toBe(12000);
    expect(await valor("")).toBe(8000);
    // o serviço é procurado NA loja do pedido
    const deOutra = await (await get(`loja=${OUTRA_LOJA}&servico=${SERVICO}`)).json();
    expect(deOutra.data.cobraOnline).toBe(false);
  });
});

describe("B11.4 — reserva do horário depois da cobrança", () => {
  const POSSE = { agendamentoId: AG, lojaId: LOJA, clienteId: CLIENTE, expiraEm: 0 };
  const RESERVA = "2030-01-01T00:00:00.000Z";
  function montarComReserva(politica = "FULL", hold: string | null = RESERVA, status = "pending") {
    montar({
      appointments: [
        { id: AG, shop_id: LOJA, client_id: CLIENTE, status, payment_hold_until: hold },
        { id: OUTRO_AG, shop_id: OUTRA_LOJA, client_id: CLIENTE, status, payment_hold_until: hold },
      ],
      tenant_payment_accounts: [{ shop_id: LOJA, policy_type: politica }],
    });
  }
  const reserva = (i = 0) =>
    (estado.sb!.tabelas.appointments[i] as { payment_hold_until: string | null })
      .payment_hold_until;

  it("o prazo da RPC (33 min) é o RESERVA_MINIMA_DO_HORARIO_MS", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(
      "supabase/migrations/20261124001580_brizu_agendamento_web_com_reserva.sql",
      "utf8",
    );
    const { RESERVA_MINIMA_DO_HORARIO_MS } =
      await import("@/lib/financeiro/cobranca-cliente.server");
    expect(sql).toContain("now() + interval '33 minutes'");
    expect(RESERVA_MINIMA_DO_HORARIO_MS).toBe(33 * 60 * 1000);
  });

  it("falha transitória: a reserva gravada com o agendamento fica (a varredura libera)", async () => {
    montarComReserva();
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
    expect(reserva()).toBe(RESERVA);
  });

  it("falha transitória sem reserva: a rota não grava reserva nenhuma (o fallback saiu)", async () => {
    montarComReserva("FULL", null);
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
    expect(reserva()).toBeNull();
  });

  it.each(["subconta_inativa", "sem_meio", "taxa_invalida", "stripe_producao_bloqueada"])(
    "recusa definitiva da loja (%s): a reserva é solta, segue como pagar no local",
    async (motivo) => {
      montarComReserva();
      estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo });
      const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
      await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
      expect(reserva()).toBeNull();
      // só o agendamento do token: o da outra loja fica como estava
      expect(reserva(1)).toBe(RESERVA);
    },
  );

  it("cobrança responde 'sem cobrança' (sinal abaixo do mínimo da Stripe): a reserva é solta", async () => {
    montarComReserva();
    estado.cobranca.mockResolvedValue({ tipo: "sem_cobranca" });
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    expect(await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never)).toEqual({
      tipo: "sem_cobranca",
    });
    expect(reserva()).toBeNull();
  });

  it("loja sem política na hora de cobrar: a reserva é solta, sem Stripe", async () => {
    montarComReserva("NONE");
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
    expect(reserva()).toBeNull();
    expect(estado.cobranca).not.toHaveBeenCalled();
  });

  it("sessão aberta: a reserva fica", async () => {
    montarComReserva();
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    expect(await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never)).toMatchObject({
      tipo: "checkout",
    });
    expect(reserva()).toBe(RESERVA);
  });

  it.each([
    ["recusa definitiva", "FULL", { tipo: "indisponivel", motivo: "sem_meio" }],
    ["sem cobrança", "FULL", { tipo: "sem_cobranca" }],
    ["loja sem política", "NONE", null],
  ])(
    "%s com falha ao soltar a reserva: responde 'tente de novo', nunca 'pague no local'",
    async (_nome, politica, resultado) => {
      montarComReserva(politica as string);
      estado.sb = makeSupabaseMock(
        {
          ...estado.sb!.tabelas,
        } as never,
        {
          gravar: true,
          rpc: {
            brizu_soltar_reserva_sem_cobranca: () => ({
              data: null,
              error: { message: "falhou", code: "57014" },
            }),
          },
        },
      );
      if (resultado) estado.cobranca.mockResolvedValue(resultado);
      const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
      expect(await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never)).toEqual({
        tipo: "indisponivel",
        motivo: "tentar_de_novo",
      });
      expect(reserva()).toBe(RESERVA);
    },
  );

  it.each(["rodada_em_voo", "inexistente", "estado_novo"])(
    "RPC de soltar responde '%s' sem erro: a reserva fica e a resposta é 'tente de novo'",
    async (estadoDaRpc) => {
      montarComReserva();
      estado.sb = makeSupabaseMock({ ...estado.sb!.tabelas } as never, {
        gravar: true,
        rpc: { brizu_soltar_reserva_sem_cobranca: () => estadoDaRpc },
      });
      estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "subconta_inativa" });
      const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
      expect(await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never)).toEqual({
        tipo: "indisponivel",
        motivo: "tentar_de_novo",
      });
      expect(reserva()).toBe(RESERVA);
    },
  );

  it("motivo desconhecido mantém a reserva (lista branca, nunca solta por engano)", async () => {
    montarComReserva();
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "motivo_novo" });
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
    expect(reserva()).toBe(RESERVA);
  });

  it("nova tentativa pela tela de pagamento com recusa definitiva: a reserva é solta", async () => {
    montarComReserva();
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "subconta_inativa" });
    const r = await post({ token: await token(), acao: "pagar" });
    expect(((await r.json()) as { data: unknown }).data).toEqual({
      tipo: "indisponivel",
      motivo: "subconta_inativa",
    });
    expect(reserva()).toBeNull();
  });

  it.each(["PENDING", "PROCESSING", "PAID"])(
    "recusa definitiva com rodada da Stripe %s: a reserva fica (a varredura fecha a rodada antes)",
    async (status) => {
      montarComReserva();
      estado.sb!.tabelas.customer_payments.push({
        id: "pg-1",
        appointment_id: AG,
        provider: "STRIPE",
        status,
      });
      estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "subconta_inativa" });
      const r = await post({ token: await token(), acao: "pagar" });
      expect(reserva()).toBe(RESERVA);
      // a sessão antiga ainda pode receber: nunca "pague no local"
      expect(((await r.json()) as { data: unknown }).data).toEqual({
        tipo: "indisponivel",
        motivo: "tentar_de_novo",
      });
    },
  );

  it("soltar é uma RPC só (trava e confere as rodadas na mesma transação)", async () => {
    montarComReserva();
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "sem_meio" });
    await post({ token: await token(), acao: "pagar" });
    expect(estado.sb!.chamadasRpc).toEqual([
      {
        nome: "brizu_soltar_reserva_sem_cobranca",
        args: { _appointment_id: AG, _shop_id: LOJA, _client_id: CLIENTE },
      },
    ]);
    // nenhuma escrita direta em appointments pela rota
    expect(
      estado.sb!.chamadas.filter((c) => c.tabela === "appointments" && c.operacao === "update"),
    ).toEqual([]);
  });

  it("rodada já encerrada (EXPIRED) não segura: a reserva é solta", async () => {
    montarComReserva();
    estado.sb!.tabelas.customer_payments.push({
      id: "pg-2",
      appointment_id: AG,
      provider: "STRIPE",
      status: "EXPIRED",
    });
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "sem_meio" });
    await post({ token: await token(), acao: "pagar" });
    expect(reserva()).toBeNull();
  });

  it("nova tentativa com falha transitória: a reserva fica", async () => {
    montarComReserva();
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    await post({ token: await token(), acao: "pagar" });
    expect(reserva()).toBe(RESERVA);
  });

  it("agendamento que já saiu de pendente: nada é escrito", async () => {
    montarComReserva("FULL", RESERVA, "confirmed");
    estado.cobranca.mockResolvedValue({ tipo: "indisponivel", motivo: "sem_meio" });
    const { cobrancaAposAgendar } = await import("@/lib/financeiro/pagamento-agendamento.server");
    await cobrancaAposAgendar(POSSE, () => ({ checkout: {} }) as never);
    expect(reserva()).toBe(RESERVA);
  });

  it("previsão não promete online com a taxa da plataforma inválida", async () => {
    const antes = process.env.PLATFORM_FEE_MODE;
    process.env.PLATFORM_FEE_MODE = "PERCENTAGE";
    process.env.PLATFORM_FEE_PERCENTAGE = "abc";
    try {
      montar({
        tenant_payment_accounts: [
          {
            shop_id: LOJA,
            stripe_status: "ACTIVE",
            card_enabled: true,
            pix_enabled: true,
            policy_type: "FULL",
            deposit_type: null,
            deposit_value: null,
          },
        ],
      });
      const j = await (await get(`loja=${LOJA}&servico=${SERVICO}`)).json();
      expect(j.data.cobraOnline).toBe(false);
    } finally {
      if (antes === undefined) delete process.env.PLATFORM_FEE_MODE;
      else process.env.PLATFORM_FEE_MODE = antes;
      delete process.env.PLATFORM_FEE_PERCENTAGE;
    }
  });
});
