/**
 * Quem tem o segredo do webhook da Woovi não decide nada: o aviso só dispara a consulta, e a situação, o valor e a data
 * do Pix saem da resposta. A Woovi e o banco são falsos, em memória; da rota até a gravação o código é o de verdade.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Linha = Record<string, unknown>;
type Cobranca = {
  correlationID?: string;
  status: string;
  value?: number;
  paidAt?: string;
};
const DIA = 86_400_000;
const em = (dias: number) => new Date(Date.now() + dias * DIA).toISOString();

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  emails: [] as Array<{ to: string; subject: string; text: string }>,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "ip",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (m: { to: string; subject: string; text: string }) => {
    estado.emails.push(m);
    return { ok: true };
  },
}));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToUser: async () => ({ sent: 0 }) }));

let naWoovi: Cobranca | null;
let foraDoAr: boolean;
let apagadas: string[];

const pix = (extra: Linha = {}): Linha => ({
  id: "pix-1",
  shop_id: "loja-1",
  plan_code: "pro_monthly",
  status: "pending",
  amount_cents: 9900,
  correlation_id: "dz23-a",
  gateway_charge_id: "g-a",
  br_code: "000201",
  expires_at: em(0.02),
  created_at: em(-0.1),
  updated_at: em(-0.1),
  paid_at: null,
  paid_at_confirmado: false,
  ativado_em: null,
  ativa_ate: null,
  ativacao_resultado: null,
  invalidar_na_woovi: false,
  ...extra,
});

function banco(linha: Linha) {
  estado.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: "loja-1",
          name: "Salão da Ana",
          owner_id: "ana",
          plan: "free",
          plan_status: "active",
          plan_origem: null,
          plan_expires_at: null,
        },
      ],
      pix_charges: [linha],
      idempotency_keys: [],
      payment_provider_events: [],
      integration_logs: [],
      brizu_marcos: [{ nome: "checkout_um_meio", em: em(-30) }],
      user_roles: [{ user_id: "equipe", role: "super_admin" }],
    },
    {
      gravar: true,
      unicas: { payment_provider_events: ["provider", "event_id"], idempotency_keys: ["key"] },
      padroes: { payment_provider_events: { received_at: new Date().toISOString() } },
      rpc: {
        brizu_gravar_estado_assinatura: (a: unknown) => {
          const { _plan, _status, _fim_periodo, _origem } = a as Record<string, unknown>;
          Object.assign(loja(), {
            plan: _plan,
            plan_status: _status,
            plan_expires_at: _fim_periodo,
            plan_origem: _origem,
          });
          return [{ gravado: true, vencimento: _fim_periodo }];
        },
        brizu_tomar_ativacao_pix: () => true,
        brizu_renovar_ativacao_pix: () => true,
        brizu_soltar_ativacao_pix: () => true,
        brizu_liberar_meio: () => true,
        brizu_reservar_meio: () => true,
      },
    },
  );
  Object.assign(estado.sb, {
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: { email: `${id}@exemplo.test` } } }),
      },
    },
  });
}
const tabela = (nome: string) => estado.sb!.tabelas[nome] as Linha[];
const loja = () => tabela("shops")[0]!;
const cobranca = () => tabela("pix_charges")[0]!;
const divergencias = () =>
  tabela("payment_provider_events").filter((e) => e.event_type === "pix_divergente");

async function avisar(charge: Linha) {
  const { Route } = await import("@/routes/api/public/hooks/woovi-webhook");
  const { POST } = (
    Route as unknown as {
      options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
    }
  ).options.server.handlers;
  const r = await POST({
    request: new Request("https://brizu.test/api/public/hooks/woovi-webhook", {
      method: "POST",
      headers: { authorization: "Bearer segredo-de-teste" },
      body: JSON.stringify({ charge: { correlationID: "dz23-a", ...charge } }),
    }),
  });
  return r.status;
}

beforeEach(() => {
  vi.stubEnv("WOOVI_APP_ID", "teste");
  vi.stubEnv("WOOVI_WEBHOOK_AUTHORIZATION", "segredo-de-teste");
  estado.emails = [];
  foraDoAr = false;
  apagadas = [];
  naWoovi = { correlationID: "dz23-a", status: "ACTIVE", value: 9900 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.woovi.com/api/v1/charge/dz23-a");
      if (init?.method === "DELETE") {
        apagadas.push(url);
        return Response.json({});
      }
      if (foraDoAr) return new Response("fora", { status: 503 });
      return naWoovi ? Response.json({ charge: naWoovi }) : new Response("{}", { status: 404 });
    }),
  );
  banco(pix());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("aviso falso, com o segredo certo", () => {
  it.each(["COMPLETED", "EXPIRED", "FAILED", "REFUNDED"])(
    "%s de um Pix que a Woovi diz aberto: nada muda",
    async (status) => {
      expect(await avisar({ status, value: 9900, paidAt: em(-1) })).toBe(500);
      expect(cobranca()).toMatchObject({ status: "pending", paid_at: null, ativado_em: null });
      expect(loja().plan).toBe("free");
      expect(tabela("idempotency_keys")).toEqual([]);
    },
  );

  it("não cala o aviso verdadeiro que vem depois", async () => {
    await avisar({ status: "COMPLETED" });
    naWoovi = { ...naWoovi!, status: "COMPLETED", paidAt: em(-0.01) };
    expect(await avisar({ status: "COMPLETED" })).toBe(200);
    expect(cobranca().status).toBe("paid");
    expect(loja().plan).toBe("pro");
  });

  it("de vencido, quando a Woovi diz pago: vale o pagamento", async () => {
    naWoovi = { ...naWoovi!, status: "COMPLETED", paidAt: em(-0.01) };
    expect(await avisar({ status: "EXPIRED" })).toBe(200);
    expect(cobranca().status).toBe("paid");
  });

  it("a data do pagamento é a da consulta, não a do aviso", async () => {
    const paga = em(-2);
    naWoovi = { ...naWoovi!, status: "COMPLETED", paidAt: paga };
    await avisar({ status: "COMPLETED", paidAt: em(-20) });
    expect(cobranca()).toMatchObject({ paid_at: paga, paid_at_confirmado: true });
  });
});

describe("a resposta da Woovi não é deste Pix", () => {
  it.each([
    ["valor menor", { value: 100 }, "recebido R$"],
    ["valor maior", { value: 990_000 }, "recebido R$"],
    ["sem valor", { value: undefined }, "sem valor"],
    ["outro código", { correlationID: "dz23-b" }, "o código da cobrança não é o nosso"],
    ["sem código", { correlationID: undefined }, "o código da cobrança não é o nosso"],
  ])("%s: não ativa, registra e avisa a plataforma uma vez", async (_nome, troca, texto) => {
    naWoovi = { ...naWoovi!, status: "COMPLETED", ...troca };
    for (let i = 0; i < 3; i++) expect(await avisar({ status: "COMPLETED" })).toBe(200);
    expect(cobranca().status).toBe("pending");
    expect(loja().plan).toBe("free");
    expect(divergencias()).toMatchObject([{ shop_id: "loja-1" }]);
    expect(estado.emails.map((e) => e.to)).toEqual(["equipe@exemplo.test"]);
    expect(estado.emails[0]!.text.replace(/\s/g, " ")).toContain(texto);
  });

  it("a rotina diária também não ativa", async () => {
    naWoovi = { ...naWoovi!, status: "COMPLETED", value: 100 };
    const { reconcilePendingPixCharges } = await import("@/lib/financeiro/billing.server");
    expect(await reconcilePendingPixCharges()).toMatchObject({ updated: 0, failed: 1 });
    expect(cobranca().status).toBe("pending");
    expect(divergencias()).toHaveLength(1);
  });

  it.each([
    ["ainda válido: prende o estabelecimento", 0.02, true],
    ["já vencido: ele pode pagar por outro meio", -0.05, false],
  ])("QR substituído, %s", async (_nome, vence, prende) => {
    banco(pix({ status: "cancelled", invalidar_na_woovi: true, expires_at: em(vence) }));
    naWoovi = { ...naWoovi!, value: 100 };
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    expect(await lojaTemPixPagavel("loja-1")).toBe(prende);
    expect(apagadas).toEqual([]);
    expect(divergencias()).toHaveLength(1);
  });

  it("Pix pendente já vencido: o estabelecimento pode pagar por outro meio, e o caso segue com a plataforma", async () => {
    banco(pix({ expires_at: em(-0.05) }));
    naWoovi = { ...naWoovi!, value: 100 };
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    expect(await lojaTemPixPagavel("loja-1")).toBe(false);
    expect(cobranca().status).toBe("pending");
    expect(estado.emails).toHaveLength(1);
  });
});

describe("aviso verdadeiro", () => {
  it("repetido: ativa uma vez só", async () => {
    naWoovi = { ...naWoovi!, status: "COMPLETED", paidAt: em(-0.01) };
    for (let i = 0; i < 3; i++) expect(await avisar({ status: "COMPLETED" })).toBe(200);
    const vence = loja().plan_expires_at;
    expect(cobranca()).toMatchObject({ status: "paid", ativacao_resultado: "aplicado" });
    tabela("idempotency_keys").length = 0;
    await avisar({ status: "COMPLETED" });
    expect(loja().plan_expires_at).toBe(vence);
  });

  it("Woovi fora do ar: nada muda, a Woovi tenta de novo, e aí vale", async () => {
    foraDoAr = true;
    expect(await avisar({ status: "COMPLETED" })).toBe(500);
    expect(cobranca().status).toBe("pending");
    expect(tabela("idempotency_keys")).toEqual([]);
    foraDoAr = false;
    naWoovi = { ...naWoovi!, status: "COMPLETED", paidAt: em(-0.01) };
    expect(await avisar({ status: "COMPLETED" })).toBe(200);
    expect(cobranca().status).toBe("paid");
  });

  it("a Woovi não conhece a cobrança: nada muda", async () => {
    naWoovi = null;
    expect(await avisar({ status: "COMPLETED" })).toBe(500);
    expect(cobranca().status).toBe("pending");
  });
});
