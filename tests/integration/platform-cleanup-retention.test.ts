import { afterEach, expect, it, vi } from "vitest";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";

import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): as três tabelas vivem
 * no mock, que aplica os filtros reais (lt/in/not), conta com
 * `{ count: "exact", head: true }` e apaga de fato no delete.
 */
type Row = Record<string, unknown>;
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
function montar(
  t: {
    idempotency_keys?: Row[];
    payment_provider_events?: Row[];
    whatsapp_audit_logs?: Row[];
    whatsapp_message_logs?: Row[];
    ai_usage_logs?: Row[];
  },
  erros: OpcoesSupabaseMock["erros"] = {},
  conversas: () => unknown = () => ({ mensagens: 0 }),
): void {
  estado.sb = makeSupabaseMock(
    {
      idempotency_keys: t.idempotency_keys ?? [],
      payment_provider_events: t.payment_provider_events ?? [],
      whatsapp_audit_logs: t.whatsapp_audit_logs ?? [],
      whatsapp_message_logs: t.whatsapp_message_logs ?? [],
      ai_usage_logs: t.ai_usage_logs ?? [],
    },
    {
      gravar: true,
      erros,
      rpc: {
        brizu_apagar_conversas_vencidas: conversas,
        brizu_limpar_conteudo_dos_envios: () => 0,
      },
    },
  );
}
const tabela = (nome: string) => estado.sb!.tabelas[nome]!;
const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
const daysAhead = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
const autorizado = () =>
  new Request("https://qa.example.invalid/api/public/hooks/platform-cleanup", {
    method: "POST",
    headers: { "x-cron-secret": "qa-synthetic-token" },
  });

vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: () => "qa-client",
  tooManyRequests: vi.fn(),
}));
vi.mock("@/lib/infra/secrets.server", () => ({
  timingSafeEqualStr: (actual: string, expected: string) => actual === expected,
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const avisar = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/plataforma/aviso-do-gasto.server", () => ({ avisarGastosDeIa: avisar }));

import { Route } from "../../src/routes/api/public/hooks/platform-cleanup";

const post = (
  Route.options.server as {
    handlers: { POST: (input: { request: Request }) => Promise<Response> };
  }
).handlers.POST;

afterEach(() => {
  // cada teste monta o próprio banco: nada de fixtures/erros herdados
  estado.sb = null;
  delete process.env.CRON_SECRET;
  vi.mocked(checkRateLimit).mockClear();
  avisar.mockClear();
});

it("preserves unexpired, unfinished and recent idempotency keys", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar({
    idempotency_keys: [
      {
        key: "expired-complete",
        created_at: daysAgo(40),
        expires_at: daysAgo(1),
        response_status: 200,
      },
      {
        key: "still-valid",
        created_at: daysAgo(40),
        expires_at: daysAhead(1),
        response_status: 200,
      },
      { key: "unfinished", created_at: daysAgo(40), expires_at: daysAgo(1), response_status: null },
      { key: "recent", created_at: daysAgo(1), expires_at: daysAgo(1), response_status: 200 },
    ],
  });

  const response = await post({ request: autorizado() });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { idempotencyKeys: 1 } });
  expect(tabela("idempotency_keys").map((row) => row.key)).toEqual([
    "still-valid",
    "unfinished",
    "recent",
  ]);
});

it("rejects missing and incorrect secrets without consuming the authenticated cron limit", async () => {
  const request = (headers: Record<string, string> = {}) =>
    new Request("https://qa.example.invalid/api/public/hooks/platform-cleanup", {
      method: "POST",
      headers,
    });

  // sem CRON_SECRET no app: nunca executa
  expect((await post({ request: request({ "x-cron-secret": "qa-synthetic-token" }) })).status).toBe(
    503,
  );
  process.env.CRON_SECRET = "qa-synthetic-token";
  expect((await post({ request: request({ "x-cron-secret": "wrong-token" }) })).status).toBe(401);
  expect((await post({ request: request() })).status).toBe(401);
  // o Bearer do segredo próprio antigo (PLATFORM_CLEANUP_SECRET) não vale mais,
  // nem com o valor certo: a rotina brizu-limpeza-plataforma usa x-cron-secret
  expect(
    (await post({ request: request({ Authorization: "Bearer qa-synthetic-token" }) })).status,
  ).toBe(401);
  expect(vi.mocked(checkRateLimit)).toHaveBeenCalledWith(
    "platform-cleanup:unauth:qa-client",
    10,
    60,
  );
  expect(vi.mocked(checkRateLimit)).not.toHaveBeenCalledWith("platform-cleanup:global", 10, 60);
});

it("reports a failed cleanup with HTTP 503 so response monitoring can detect it", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar(
    {
      idempotency_keys: [
        {
          key: "expired-complete",
          created_at: daysAgo(40),
          expires_at: daysAgo(1),
          response_status: 200,
        },
      ],
    },
    { "idempotency_keys.delete": { message: "synthetic write failed" } },
  );

  const response = await post({ request: autorizado() });

  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false });
  expect(tabela("idempotency_keys")).toHaveLength(1);
});

it("reports a failed count with HTTP 503", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar({}, { "idempotency_keys.select": { message: "synthetic read failed" } });

  const response = await post({ request: autorizado() });

  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false });
});

it("eventos de pagamento: só os processados/ignorados com mais de 90 dias saem", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar({
    payment_provider_events: [
      { id: "velho-processado", processing_status: "processed", received_at: daysAgo(91) },
      { id: "velho-ignorado", processing_status: "skipped", received_at: daysAgo(120) },
      { id: "velho-com-falha", processing_status: "failed", received_at: daysAgo(200) },
      { id: "velho-pendente", processing_status: "pending", received_at: daysAgo(200) },
      { id: "no-limite", processing_status: "processed", received_at: daysAgo(89) },
      { id: "recente", processing_status: "processed", received_at: daysAgo(10) },
    ],
  });

  const response = await post({ request: autorizado() });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { providerEvents: 2 } });
  expect(tabela("payment_provider_events").map((r) => r.id)).toEqual([
    "velho-com-falha",
    "velho-pendente",
    "no-limite",
    "recente",
  ]);
});

it("auditoria do WhatsApp: só o que passou de 180 dias sai", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar({
    whatsapp_audit_logs: [
      { id: "velho", created_at: daysAgo(181) },
      { id: "no-prazo", created_at: daysAgo(179) },
    ],
  });

  const response = await post({ request: autorizado() });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { whatsappAuditLogs: 1 } });
  expect(tabela("whatsapp_audit_logs").map((r) => r.id)).toEqual(["no-prazo"]);
});

it("registros do WhatsApp: passados 30 dias saem", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar({
    whatsapp_message_logs: [
      { id: "velho", created_at: daysAgo(31) },
      { id: "no-prazo", created_at: daysAgo(29) },
    ],
  });

  const response = await post({ request: autorizado() });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { whatsappMessageLogs: 1 } });
  expect(tabela("whatsapp_message_logs").map((r) => r.id)).toEqual(["no-prazo"]);
});

it("consumo de IA: passados 13 meses sai, e falhar aparece no resultado", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  const ai_usage_logs = [
    { id: "velho", created_at: daysAgo(401) },
    { id: "mesmo-mes-do-ano-anterior", created_at: daysAgo(397) },
  ];
  montar({ ai_usage_logs });
  const response = await post({ request: autorizado() });
  expect(await response.json()).toMatchObject({ ok: true, data: { aiUsageLogs: 1 } });
  expect(tabela("ai_usage_logs").map((r) => r.id)).toEqual(["mesmo-mes-do-ano-anterior"]);

  montar({ ai_usage_logs }, { "ai_usage_logs.delete": { message: "db down" } });
  expect((await post({ request: autorizado() })).status).toBe(503);
});

const chamadasDasConversas = () =>
  estado.sb!.chamadasRpc.filter((c) => c.nome === "brizu_apagar_conversas_vencidas");

it("conversas vencidas: chama a função em lotes até acabar e soma", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  const lotes = [1000, 3];
  montar({}, {}, () => ({ mensagens: lotes.shift() ?? 0 }));

  const response = await post({ request: autorizado() });

  expect(await response.json()).toMatchObject({ ok: true, data: { expiredMessages: 1003 } });
  expect(chamadasDasConversas().map((c) => c.args)).toEqual([{ _limite: 1000 }, { _limite: 1000 }]);
  expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toContain("brizu_limpar_conteudo_dos_envios");
});

it("conversas vencidas: se a função falha, responde 503, não repete e as outras limpezas valem", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar(
    {
      idempotency_keys: [
        { key: "x", created_at: daysAgo(40), expires_at: daysAgo(1), response_status: 200 },
      ],
    },
    {},
    () => ({ data: null, error: { message: "fora" } }),
  );

  const response = await post({ request: autorizado() });

  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({
    ok: false,
    data: { idempotencyKeys: 1, expiredMessages: 0 },
  });
  expect(chamadasDasConversas()).toHaveLength(1);
  expect(tabela("idempotency_keys")).toEqual([]);
});

it("segredo errado não toca no banco", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar({
    idempotency_keys: [
      { key: "x", created_at: daysAgo(40), expires_at: daysAgo(1), response_status: 200 },
    ],
  });
  const r = await post({
    request: new Request("https://qa.example.invalid/api/public/hooks/platform-cleanup", {
      method: "POST",
      headers: { Authorization: "Bearer errado" },
    }),
  });
  expect(r.status).toBe(401);
  expect(estado.sb!.chamadas).toEqual([]);
});

it("aviso do gasto com IA que falha: a limpeza vale, e a rotina sai com erro", async () => {
  process.env.CRON_SECRET = "qa-synthetic-token";
  montar({
    idempotency_keys: [
      { key: "x", created_at: daysAgo(40), expires_at: daysAgo(1), response_status: 200 },
    ],
  });
  avisar.mockRejectedValueOnce(new Error("caiu"));
  const r = await post({ request: autorizado() });
  expect(r.status).toBe(503);
  expect(await r.json()).toMatchObject({ ok: false, data: { idempotencyKeys: 1 } });
  expect(tabela("idempotency_keys")).toEqual([]);
  expect((await post({ request: autorizado() })).status).toBe(200);
  expect(avisar).toHaveBeenCalledTimes(2);
});
