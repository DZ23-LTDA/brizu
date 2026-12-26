/**
 * Deduplicação do webhook da Woovi (B9): o INSERT da chave é o claim atômico.
 * A tabela falsa de idempotency_keys respeita a chave primária (23505) e os
 * filtros usados na retomada condicional, como o Postgres.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = {
  key: string;
  response_status: number | null;
  response_body: unknown;
  created_at: string;
};

const estado = vi.hoisted(() => ({
  chaves: new Map<string, Linha>(),
  falharInsert: null as null | { code: string; message: string },
  cobrancas: [] as Array<Record<string, string>>,
}));
const applyWooviWebhook = vi.hoisted(() => vi.fn());
const conferirEstornoDoPix = vi.hoisted(() => vi.fn());

function tabelaChaves() {
  const filtros: Array<(l: Linha) => boolean> = [];
  let op: "select" | "insert" | "update" | "delete" = "select";
  let valores: Partial<Linha> = {};
  let devolverLinhas = false;
  const q = {
    insert(v: Partial<Linha>) {
      op = "insert";
      valores = v;
      return q;
    },
    update(v: Partial<Linha>) {
      op = "update";
      valores = v;
      return q;
    },
    delete() {
      op = "delete";
      return q;
    },
    select() {
      if (op !== "select") devolverLinhas = true;
      return q;
    },
    eq(c: string, v: unknown) {
      const json = /^(\w+)->>(\w+)$/.exec(c);
      if (json) {
        // como o PostgREST: coluna jsonb ->> campo, comparado como texto
        filtros.push((l) => {
          const doc = l[json[1] as keyof Linha] as Record<string, unknown> | null;
          return doc != null && String(doc[json[2]!]) === v;
        });
      } else {
        filtros.push((l) => l[c as keyof Linha] === v);
      }
      return q;
    },
    is(c: keyof Linha, v: unknown) {
      filtros.push((l) => l[c] === v);
      return q;
    },
    lt(c: keyof Linha, v: string) {
      filtros.push((l) => String(l[c]) < v);
      return q;
    },
    maybeSingle() {
      return q;
    },
    then(ok: (r: unknown) => unknown, falha?: (e: unknown) => unknown) {
      return Promise.resolve(executar()).then(ok, falha);
    },
  };
  function alvo() {
    return [...estado.chaves.values()].filter((l) => filtros.every((f) => f(l)));
  }
  function executar() {
    if (op === "insert") {
      if (estado.falharInsert) return { data: null, error: estado.falharInsert };
      const key = valores.key!;
      if (estado.chaves.has(key)) {
        return { data: null, error: { code: "23505", message: "duplicate key" } };
      }
      estado.chaves.set(key, {
        key,
        response_status: valores.response_status ?? null,
        response_body: valores.response_body ?? null,
        created_at: new Date().toISOString(),
      });
      return { data: null, error: null };
    }
    if (op === "update") {
      const linhas = alvo();
      for (const l of linhas) Object.assign(l, valores);
      return { data: devolverLinhas ? linhas.map((l) => ({ key: l.key })) : null, error: null };
    }
    if (op === "delete") {
      for (const l of alvo()) estado.chaves.delete(l.key);
      return { data: null, error: null };
    }
    const [primeira] = alvo();
    return { data: primeira ?? null, error: null };
  }
  return q;
}

/** pix_charges: a cobrança c1 é achada pelo correlationID ou pelo id da Woovi. */
function tabelaCobrancas() {
  const filtros: Array<(l: Record<string, string>) => boolean> = [];
  const q: Record<string, unknown> = {
    select: () => q,
    order: () => q,
    limit: () => q,
    eq: (c: string, v: string) => {
      filtros.push((l) => l[c] === v);
      return q;
    },
    then: (ok: (r: unknown) => unknown) =>
      Promise.resolve({
        data: estado.cobrancas.filter((l) => filtros.every((f) => f(l))),
        error: null,
      }).then(ok),
  };
  return q;
}

function tabelaQualquer() {
  const q: Record<string, unknown> = {};
  for (const m of ["insert", "update", "select", "eq", "is", "lt", "maybeSingle"]) {
    q[m] = () => q;
  }
  q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok);
  return q;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (t: string) =>
      t === "idempotency_keys"
        ? tabelaChaves()
        : t === "pix_charges"
          ? tabelaCobrancas()
          : tabelaQualquer(),
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: vi.fn().mockReturnValue("127.0.0.1"),
  tooManyRequests: vi.fn(),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/financeiro/billing.server", () => ({
  applyWooviWebhook: (...a: unknown[]) => applyWooviWebhook(...a),
  conferirEstornoDoPix,
}));

import { CLAIM_PARADO_MS, Route } from "@/routes/api/public/hooks/woovi-webhook";

const post = (
  Route.options.server as unknown as {
    handlers: { POST: (i: { request: Request }) => Promise<Response> };
  }
).handlers.POST;

const CHAVE = "woovi-webhook:pix:pix-1:COMPLETED";

function entrega(corpo: unknown = { charge: { correlationID: "c1", status: "COMPLETED" } }) {
  return post({
    request: new Request("http://x", {
      method: "POST",
      headers: { authorization: "Bearer woovi-secret" },
      body: JSON.stringify(corpo),
    }),
  });
}

describe("webhook da Woovi: deduplicação atômica", () => {
  beforeEach(() => {
    process.env.WOOVI_WEBHOOK_AUTHORIZATION = "woovi-secret";
    estado.chaves.clear();
    estado.falharInsert = null;
    estado.cobrancas = [{ id: "pix-1", correlation_id: "c1", gateway_charge_id: "g1" }];
    applyWooviWebhook.mockReset();
    conferirEstornoDoPix.mockReset();
    applyWooviWebhook.mockResolvedValue({ applied: true });
  });

  it("primeira entrega aplica e marca o claim como concluído", async () => {
    const r = await entrega();
    expect(r.status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
    expect(estado.chaves.get(CHAVE)?.response_status).toBe(200);
  });

  describe("aviso de devolução, em que a cobrança ainda vem como paga", () => {
    const devolucao = {
      event: "OPENPIX:TRANSACTION_REFUND_RECEIVED",
      charge: { correlationID: "c1", status: "COMPLETED" },
      pix: { value: 9900, partial: false },
    };

    it("depois do pagamento concluído, não é descartado como repetição", async () => {
      await entrega();
      conferirEstornoDoPix.mockResolvedValue("total");
      expect((await entrega(devolucao)).status).toBe(200);
      expect(conferirEstornoDoPix).toHaveBeenCalledExactlyOnceWith("pix-1");
      expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
    });

    it("chega antes do aviso de pagamento: não ocupa o lugar dele", async () => {
      conferirEstornoDoPix.mockResolvedValue("nenhum");
      await entrega(devolucao);
      expect(estado.chaves.size).toBe(0);
      expect((await entrega()).status).toBe(200);
      expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
    });

    it("ainda em andamento ou sem resposta da Woovi: pede nova tentativa", async () => {
      conferirEstornoDoPix.mockResolvedValueOnce("em_andamento");
      expect((await entrega(devolucao)).status).toBe(500);
      conferirEstornoDoPix.mockRejectedValueOnce(new Error("fora do ar"));
      expect((await entrega(devolucao)).status).toBe(500);
    });

    it("sem dizer de qual cobrança é: aceita, e a conferência diária acha", async () => {
      const novo = { event: "PIX_TRANSACTION_REFUND_SENT_CONFIRMED", refundTransaction: {} };
      expect((await entrega(novo)).status).toBe(200);
      expect(conferirEstornoDoPix).not.toHaveBeenCalled();
    });
  });

  it("repetição de evento concluído → 200 sem reprocessar", async () => {
    await entrega();
    const r = await entrega();
    expect(r.status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
  });

  it("duas entregas simultâneas: só uma aplica, a outra pede nova tentativa", async () => {
    let soltar!: () => void;
    applyWooviWebhook.mockImplementationOnce(
      () => new Promise((ok) => (soltar = () => ok({ applied: true }))),
    );
    const primeira = entrega();
    await vi.waitFor(() => expect(applyWooviWebhook).toHaveBeenCalledTimes(1));
    const segunda = await entrega();
    expect(segunda.status).toBe(500);
    soltar();
    expect((await primeira).status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
  });

  it("claim parado (processo caiu no meio) é retomado pela retentativa", async () => {
    estado.chaves.set(CHAVE, {
      key: CHAVE,
      response_status: null,
      response_body: null,
      created_at: new Date(Date.now() - CLAIM_PARADO_MS - 60_000).toISOString(),
    });
    const r = await entrega();
    expect(r.status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
    expect(estado.chaves.get(CHAVE)?.response_status).toBe(200);
  });

  it("falha ao aplicar devolve o claim e a retentativa aplica", async () => {
    applyWooviWebhook.mockRejectedValueOnce(new Error("banco fora"));
    expect((await entrega()).status).toBe(500);
    expect(estado.chaves.has(CHAVE)).toBe(false);
    expect((await entrega()).status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(2);
  });

  it("erro do banco ao gravar o claim → 500 sem aplicar", async () => {
    estado.falharInsert = { code: "08006", message: "conexão caiu" };
    expect((await entrega()).status).toBe(500);
    expect(applyWooviWebhook).not.toHaveBeenCalled();
  });

  it("dono antigo que perdeu a posse não apaga nem conclui o claim de quem retomou", async () => {
    // A trava aplicando; o claim fica velho; B retoma e conclui; A falha depois
    let falharA!: () => void;
    applyWooviWebhook.mockImplementationOnce(
      () => new Promise((_ok, falha) => (falharA = () => falha(new Error("A caiu")))),
    );
    const a = entrega();
    await vi.waitFor(() => expect(applyWooviWebhook).toHaveBeenCalledTimes(1));
    estado.chaves.get(CHAVE)!.created_at = new Date(
      Date.now() - CLAIM_PARADO_MS - 60_000,
    ).toISOString();
    expect((await entrega()).status).toBe(200); // B retoma e conclui
    expect(estado.chaves.get(CHAVE)?.response_status).toBe(200);
    falharA();
    expect((await a).status).toBe(500);
    // o claim concluído por B continua lá: uma terceira entrega não reprocessa
    expect(estado.chaves.get(CHAVE)?.response_status).toBe(200);
    expect((await entrega()).status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(2);
  });

  it("cobrança ainda não visível (unknown_charge) não conclui: a retentativa aplica", async () => {
    applyWooviWebhook.mockResolvedValueOnce({ applied: false, reason: "unknown_charge" });
    expect((await entrega()).status).toBe(500);
    expect(estado.chaves.has(CHAVE)).toBe(false);
    expect((await entrega()).status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["sem motivo", undefined],
    ["motivo desconhecido", "motivo_novo"],
  ])("applied:false %s não conclui: devolve o claim", async (_nome, reason) => {
    applyWooviWebhook.mockResolvedValueOnce({ applied: false, reason });
    expect((await entrega()).status).toBe(500);
    expect(estado.chaves.has(CHAVE)).toBe(false);
  });

  it("transição ignorada é definitiva: conclui", async () => {
    applyWooviWebhook.mockResolvedValueOnce({ applied: false, reason: "transicao_ignorada" });
    expect((await entrega()).status).toBe(200);
    expect(estado.chaves.get(CHAVE)?.response_status).toBe(200);
  });

  it("motivo definitivo (no_change) conclui: repetição não reprocessa", async () => {
    applyWooviWebhook.mockResolvedValueOnce({ applied: false, reason: "no_change" });
    expect((await entrega()).status).toBe(200);
    expect((await entrega()).status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
  });

  it("mesma cobrança por correlationID e depois pelo id da Woovi: aplica uma vez só", async () => {
    expect((await entrega()).status).toBe(200);
    const r = await post({
      request: new Request("http://x", {
        method: "POST",
        headers: { authorization: "Bearer woovi-secret" },
        body: JSON.stringify({ charge: { chargeID: "g1", status: "COMPLETED" } }),
      }),
    });
    expect(r.status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
  });

  const comCorrelacao = (correlationID: string) =>
    post({
      request: new Request("http://x", {
        method: "POST",
        headers: { authorization: "Bearer woovi-secret" },
        body: JSON.stringify({ charge: { correlationID, status: "COMPLETED" } }),
      }),
    });

  it("cobrança nossa (dz23-) ainda não visível: 500 sem gravar claim", async () => {
    estado.cobrancas = [];
    expect((await comCorrelacao("dz23-loja-pix")).status).toBe(500);
    expect(estado.chaves.size).toBe(0);
    expect(applyWooviWebhook).not.toHaveBeenCalled();
  });

  it("cobrança de fora do Brizu: 200 sem claim (a Woovi não acumula falhas)", async () => {
    estado.cobrancas = [];
    expect((await comCorrelacao("outra-conta-123")).status).toBe(200);
    expect(estado.chaves.size).toBe(0);
    expect(applyWooviWebhook).not.toHaveBeenCalled();
  });

  it("chave antiga (gravada ANTES de aplicar, no código anterior) não é atalho: reaplica", async () => {
    const antiga = "woovi-webhook:c1:COMPLETED";
    estado.chaves.set(antiga, {
      key: antiga,
      response_status: 200,
      response_body: { ok: true },
      created_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    });
    // o processo antigo pode ter caído entre gravar 200 e aplicar: reaplicar é
    // seguro (idempotente) e evita um Pix pago sem ativação
    expect((await entrega()).status).toBe(200);
    expect(applyWooviWebhook).toHaveBeenCalledTimes(1);
    expect(estado.chaves.get(CHAVE)?.response_status).toBe(200);
  });
});
