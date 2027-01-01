/**
 * Webhook da Meta: uma loja não injeta mensagem no atendimento de outra.
 *
 * Rota REAL (src/routes/api/public/meta-webhook.ts) com a assinatura REAL
 * (HMAC-SHA256 do corpo cru, comparação em tempo constante). Simulados: o banco
 * (integration_providers responde pelo phone_number_id consultado, como o
 * filtro config->>phone_number_id faz), a decifragem do appSecret da loja, o
 * limite por IP, o log e o processamento da mensagem.
 *
 * Regra: o segredo institucional (app da plataforma, só a Meta assina com ele)
 * autentica qualquer phone_number_id; o appSecret de uma loja só autentica um
 * corpo cujos phone_number_id são TODOS dela. A loja de destino é a do
 * phone_number_id resolvido no banco, e vai explícita ao processamento.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const g = vi.hoisted(() => ({
  processar: vi.fn(),
  /** linhas de integration_providers (kind whatsapp) */
  linhas: [] as Array<{
    shop_id: string;
    config: Record<string, unknown>;
    credentials_enc: Record<string, string>;
    enabled: boolean;
  }>,
  falharBusca: false,
  idempotencia: [] as unknown[],
  buscas: 0,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => {
      if (tabela === "integration_providers") {
        let id = "";
        const q = {
          select: () => q,
          eq: () => q,
          filter: (_c: string, _op: string, valor: string) => {
            id = valor;
            return q;
          },
          then: (res: (v: unknown) => unknown) => {
            g.buscas++;
            return Promise.resolve(
              g.falharBusca
                ? { data: null, error: { code: "57014" } }
                : {
                    data: g.linhas.filter((l) => l.config.phone_number_id === id),
                    error: null,
                  },
            ).then(res);
          },
        };
        return q;
      }
      // idempotency_keys
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async (linha: unknown) => {
          g.idempotencia.push(linha);
          return { error: null };
        },
      };
      return q;
    },
  },
}));
vi.mock("@/lib/infra/secrets.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/secrets.server")>()),
  // envelope sintético "enc:<segredo>"; o resto (tempo constante) é o real
  decryptSecret: async (v: string | null | undefined) =>
    v?.startsWith("enc:") ? v.slice(4) : null,
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: vi.fn().mockReturnValue("127.0.0.1"),
  tooManyRequests: vi.fn(),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/atendimento/whatsapp-inbound.server", () => ({
  processWhatsAppInbound: g.processar,
}));

import {
  META_WEBHOOK_MAX_PHONE_NUMBER_IDS,
  Route as MetaRoute,
} from "../../src/routes/api/public/meta-webhook";

type Post = (i: { request: Request }) => Promise<Response>;
const post = (MetaRoute.options.server as unknown as { handlers: { POST: Post } }).handlers.POST;

const LOJA_A = { shop_id: "loja-a", pn: "PN-A", numero: "5561900000001", segredo: "segredo-da-a" };
const LOJA_B = { shop_id: "loja-b", pn: "PN-B", numero: "5561900000002", segredo: "segredo-da-b" };
const INSTITUCIONAL = "segredo-institucional";

function linha(loja: typeof LOJA_A, pn = loja.pn) {
  return {
    shop_id: loja.shop_id,
    config: { phone_number_id: pn, display_phone_number: loja.numero },
    credentials_enc: { appSecret: `enc:${loja.segredo}` },
    enabled: true,
    // B2: a Meta confirmou a posse do número (a linha de antes do B2 fica nula)
    phone_ownership_verified_at: "2026-12-23T00:00:00Z" as string | null,
  };
}

let seq = 0;
/** uma mudança com uma mensagem para cada phone_number_id pedido */
function corpo(...pns: string[]) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: pns.map((pn) => ({
          field: "messages",
          value: {
            // o número do corpo nunca é autoridade
            metadata: { phone_number_id: pn, display_phone_number: "5511999999999" },
            messages: [
              {
                id: `wamid.${++seq}`,
                from: "5511988887777",
                type: "text",
                timestamp: String(Math.floor(Date.now() / 1000)),
                text: { body: "oi" },
              },
            ],
            contacts: [{ profile: { name: "Cliente" } }],
          },
        })),
      },
    ],
  });
}

function assinado(raw: string, segredo: string) {
  return post({
    request: new Request("http://localhost/api/public/meta-webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": `sha256=${createHmac("sha256", segredo).update(raw).digest("hex")}`,
      },
      body: raw,
    }),
  });
}

beforeEach(() => {
  g.processar.mockReset().mockResolvedValue({ ok: true });
  g.linhas = [linha(LOJA_A), linha(LOJA_B)];
  g.falharBusca = false;
  g.idempotencia = [];
  g.buscas = 0;
  delete process.env.DZ23_META_APP_SECRET;
  delete process.env.META_APP_SECRET;
});

describe("webhook da Meta entre lojas (app da própria loja)", () => {
  it("assinatura válida da loja A com corpo apontando para a loja B: 401, nada processado", async () => {
    const r = await assinado(corpo(LOJA_B.pn), LOJA_A.segredo);
    expect(r.status).toBe(401);
    expect(g.processar).not.toHaveBeenCalled();
    expect(g.idempotencia).toEqual([]);
  });

  it("loja A declara o phone_number_id da B (texto livre) e assina com o segredo dela: nada entra em loja nenhuma", async () => {
    g.linhas.push(linha(LOJA_A, LOJA_B.pn));
    const r = await assinado(corpo(LOJA_B.pn), LOJA_A.segredo);
    // ambíguo: a assinatura é de quem declara, mas ninguém recebe (503 sem processar)
    expect(r.status).toBe(503);
    expect(g.processar).not.toHaveBeenCalled();
    expect(g.idempotencia).toEqual([]);
  });

  it("corpo misturando A e B, assinado com o segredo da A: 401 (o segredo só vale para corpo todo dela)", async () => {
    const r = await assinado(corpo(LOJA_A.pn, LOJA_B.pn), LOJA_A.segredo);
    expect(r.status).toBe(401);
    expect(g.processar).not.toHaveBeenCalled();
  });

  it("corpo da própria loja A com o segredo da A: entra no atendimento DA A", async () => {
    const r = await assinado(corpo(LOJA_A.pn), LOJA_A.segredo);
    expect(r.status).toBe(200);
    expect(g.processar).toHaveBeenCalledTimes(1);
    expect(g.processar).toHaveBeenCalledWith(
      expect.objectContaining({ shop_id: "loja-a", to: LOJA_A.numero }),
    );
  });

  it("dois números da mesma loja, segredo só na linha do segundo: autentica e entra na loja", async () => {
    g.linhas = [{ ...linha(LOJA_A), credentials_enc: {} }, linha(LOJA_A, "PN-A2"), linha(LOJA_B)];
    const r = await assinado(corpo(LOJA_A.pn, "PN-A2"), LOJA_A.segredo);
    expect(r.status).toBe(200);
    expect(g.processar).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["nunca cadastrado", () => {}, "PN-A-NOVO"],
    [
      "com a linha desligada",
      () => g.linhas.push({ ...linha(LOJA_A, "PN-A2"), enabled: false }),
      "PN-A2",
    ],
  ])(
    "corpo da A com outro número dela %s: entra a mensagem do número ligado, a outra fica fora",
    async (_, preparar, outro) => {
      preparar();
      const r = await assinado(corpo(LOJA_A.pn, outro), LOJA_A.segredo);
      expect(r.status).toBe(200);
      expect(g.processar).toHaveBeenCalledTimes(1);
      expect(g.processar).toHaveBeenCalledWith(expect.objectContaining({ shop_id: "loja-a" }));
    },
  );

  it("corpo da A com um id sem destino e um da B: 401 (os resolvidos são de duas lojas)", async () => {
    const r = await assinado(corpo(LOJA_A.pn, "PN-A-NOVO", LOJA_B.pn), LOJA_A.segredo);
    expect(r.status).toBe(401);
    expect(g.processar).not.toHaveBeenCalled();
  });

  it("corpo da A com um id ambíguo: o segredo da A não entrega nem os da A (503, ninguém recebe)", async () => {
    g.linhas.push(linha(LOJA_A, LOJA_B.pn));
    const r = await assinado(corpo(LOJA_A.pn, LOJA_B.pn), LOJA_A.segredo);
    expect(r.status).toBe(503);
    expect(g.processar).not.toHaveBeenCalled();
    expect(g.idempotencia).toEqual([]);
  });

  it("sem segredo nenhum e com segredo errado: a mesma resposta (não revela quais ids existem)", async () => {
    const semLoja = await assinado(corpo("PN-DESCONHECIDO"), "qualquer");
    const errado = await assinado(corpo(LOJA_A.pn), "qualquer");
    expect(semLoja.status).toBe(401);
    expect(errado.status).toBe(401);
    expect(await semLoja.json()).toEqual(await errado.json());
  });

  it("id ambíguo e corpo assinado por uma das lojas que o declaram: 503 sem processar", async () => {
    g.linhas.push(linha(LOJA_A, LOJA_B.pn));
    const r = await assinado(corpo(LOJA_B.pn), LOJA_B.segredo);
    expect(r.status).toBe(503);
    expect(g.processar).not.toHaveBeenCalled();
    expect(g.idempotencia).toEqual([]);
  });

  it("id ambíguo e assinatura de ninguém: 401", async () => {
    g.linhas.push(linha(LOJA_A, LOJA_B.pn));
    const r = await assinado(corpo(LOJA_B.pn), "segredo-de-ninguem");
    expect(r.status).toBe(401);
  });

  it("B2: linha com posse a confirmar não recebe e o appSecret dela não autentica", async () => {
    g.linhas = [{ ...linha(LOJA_A), phone_ownership_verified_at: null }, linha(LOJA_B)];
    const r = await assinado(corpo(LOJA_A.pn), LOJA_A.segredo);
    expect(r.status).toBe(401);
    expect(g.processar).not.toHaveBeenCalled();
  });

  it("segredo de loja desligada não autentica", async () => {
    g.linhas = [{ ...linha(LOJA_A), enabled: false }, linha(LOJA_B)];
    const r = await assinado(corpo(LOJA_A.pn), LOJA_A.segredo);
    expect(r.status).toBe(401);
    expect(g.processar).not.toHaveBeenCalled();
  });
});

describe("webhook da Meta entre lojas (app da plataforma)", () => {
  beforeEach(() => {
    process.env.DZ23_META_APP_SECRET = INSTITUCIONAL;
  });

  it("assinado pela plataforma: cada mensagem vai para a loja do SEU phone_number_id", async () => {
    const r = await assinado(corpo(LOJA_A.pn, LOJA_B.pn), INSTITUCIONAL);
    expect(r.status).toBe(200);
    expect(g.processar.mock.calls.map((c) => (c[0] as { shop_id: string }).shop_id)).toEqual([
      "loja-a",
      "loja-b",
    ]);
  });

  it("linha do Cadastro Incorporado (sem segredo por linha) recebe pelo segredo institucional", async () => {
    // o Embedded Signup grava a linha sem credentials_enc.appSecret; o webhook a
    // autentica pelo segredo institucional da plataforma, não por segredo da linha
    g.linhas = [{ ...linha(LOJA_A), credentials_enc: {} }];
    const r = await assinado(corpo(LOJA_A.pn), INSTITUCIONAL);
    expect(r.status).toBe(200);
    expect(g.processar.mock.calls.map((c) => (c[0] as { shop_id: string }).shop_id)).toEqual([
      "loja-a",
    ]);
  });

  it("B2: assinado pela plataforma, o número com posse a confirmar não entra; o provado entra", async () => {
    g.linhas = [linha(LOJA_A), { ...linha(LOJA_B), phone_ownership_verified_at: null }];
    const r = await assinado(corpo(LOJA_A.pn, LOJA_B.pn), INSTITUCIONAL);
    expect(r.status).toBe(200);
    expect(g.processar.mock.calls.map((c) => (c[0] as { shop_id: string }).shop_id)).toEqual([
      "loja-a",
    ]);
  });

  it("mesmo com o segredo institucional, a loja A não assina pelo app dela um corpo da B", async () => {
    const r = await assinado(corpo(LOJA_B.pn), LOJA_A.segredo);
    expect(r.status).toBe(401);
    expect(g.processar).not.toHaveBeenCalled();
  });

  it("phone_number_id declarado por duas lojas: ambíguo, ninguém recebe", async () => {
    g.linhas.push(linha(LOJA_A, LOJA_B.pn));
    const r = await assinado(corpo(LOJA_B.pn), INSTITUCIONAL);
    // 503: a Meta reenvia depois que a configuração for corrigida (não se perde)
    expect(r.status).toBe(503);
    expect(g.processar).not.toHaveBeenCalled();
    expect(g.idempotencia).toEqual([]);
  });

  it("a dona legítima desligou a dela e outra loja declara o mesmo id: ninguém recebe", async () => {
    g.linhas = [{ ...linha(LOJA_B), enabled: false }, linha(LOJA_A, LOJA_B.pn)];
    const r = await assinado(corpo(LOJA_B.pn), INSTITUCIONAL);
    expect(r.status).toBe(503);
    expect(g.processar).not.toHaveBeenCalled();
  });

  it("phone_number_id sem loja: não procura loja pelo telefone, ninguém recebe", async () => {
    const r = await assinado(corpo("PN-DESCONHECIDO"), INSTITUCIONAL);
    expect(r.status).toBe(200);
    expect(g.processar).not.toHaveBeenCalled();
  });

  it("a gravação da mensagem falha: 503 e sem chave de idempotência (a reentrega tenta de novo)", async () => {
    g.processar.mockResolvedValue({ ok: false, error: "conversation_failed" });
    const r = await assinado(corpo(LOJA_A.pn), INSTITUCIONAL);
    expect(r.status).toBe(503);
    expect(g.idempotencia).toEqual([]);
  });

  it("uma gravada e outra falha: só a gravada ganha a chave", async () => {
    g.processar.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
    const r = await assinado(corpo(LOJA_A.pn, LOJA_B.pn), INSTITUCIONAL);
    expect(r.status).toBe(503);
    expect(g.idempotencia).toHaveLength(1);
  });

  it("banco fora na busca da loja: 503, nada processado (a Meta reenvia)", async () => {
    g.falharBusca = true;
    const r = await assinado(corpo(LOJA_A.pn), INSTITUCIONAL);
    expect(r.status).toBe(503);
    expect(g.processar).not.toHaveBeenCalled();
  });
});

describe("webhook da Meta: corpo anônimo não multiplica consultas ao banco", () => {
  it("mais phone_number_id distintos que o teto: 400 sem nenhuma consulta", async () => {
    const ids = Array.from({ length: META_WEBHOOK_MAX_PHONE_NUMBER_IDS + 1 }, (_v, i) => `PN-${i}`);
    const r = await assinado(corpo(...ids), "qualquer");
    expect(r.status).toBe(400);
    expect(g.buscas).toBe(0);
    expect(g.processar).not.toHaveBeenCalled();
  });

  it("no teto: uma consulta por id e nenhuma a mais", async () => {
    const ids = Array.from({ length: META_WEBHOOK_MAX_PHONE_NUMBER_IDS }, (_v, i) => `PN-${i}`);
    const r = await assinado(corpo(...ids), "qualquer");
    expect(r.status).toBe(401);
    expect(g.buscas).toBe(META_WEBHOOK_MAX_PHONE_NUMBER_IDS);
  });

  it("phone_number_id fora do formato (pontuação de filtro): 400 sem consulta", async () => {
    const r = await assinado(corpo("PN-A,PN-B"), "qualquer");
    expect(r.status).toBe(400);
    expect(g.buscas).toBe(0);
  });
});
