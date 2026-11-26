import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  rows: [] as Row[],
  reminders: [] as Row[],
  claims: new Map<string, Row>(),
  send: vi.fn(),
  rate: vi.fn(),
  fail: "",
}));
function query(table: string) {
  let mode = "select";
  let body: Row = {};
  let single = false;
  let ordem: { coluna: string; asc: boolean } | null = null;
  let limite = Infinity;
  const filters: Array<(row: Row) => boolean> = [];
  const builder = {
    select: () => builder,
    // como o PostgREST: ordem por (coluna, id), limite e cursor de keyset
    limit: (n: number) => {
      limite = n;
      return builder;
    },
    order: (coluna: string, o: { ascending: boolean }) => {
      if (!ordem) ordem = { coluna, asc: o.ascending };
      return builder;
    },
    abortSignal: () => builder,
    or: (filtro: string) => {
      const soId = /^id\.(gt|lt)\."([^"]+)"$/.exec(filtro);
      if (soId) {
        const [, op, id] = soId;
        filters.push((row) => (op === "gt" ? String(row.id) > id! : String(row.id) < id!));
        return builder;
      }
      const m =
        /^(\w+)\.(gt|lt)\."([^"]+)",and\((\w+)\.eq\."([^"]+)",id\.(gt|lt)\."([^"]+)"\)$/.exec(
          filtro,
        );
      if (!m || m[1] !== m[4] || m[3] !== m[5]) throw new Error(`filtro or inesperado: ${filtro}`);
      const [, c, op, v, , , , id] = m;
      filters.push((row) => {
        const x = String(row[c!]);
        if (x === v) return op === "gt" ? String(row.id) > id! : String(row.id) < id!;
        return op === "gt" ? x > v! : x < v!;
      });
      return builder;
    },
    insert: (value: Row) => {
      mode = "insert";
      body = value;
      return builder;
    },
    update: (value: Row) => {
      mode = "update";
      body = value;
      return builder;
    },
    delete: () => {
      mode = "delete";
      return builder;
    },
    eq: (key: string, value: unknown) => {
      filters.push((row) => row[key] === value);
      return builder;
    },
    is: (key: string, value: unknown) => {
      filters.push((row) => (row[key] ?? null) === value);
      return builder;
    },
    in: (key: string, value: unknown[]) => {
      filters.push((row) => value.includes(row[key]));
      return builder;
    },
    lt: (key: string, value: string) => {
      filters.push((row) => String(row[key]) < value);
      return builder;
    },
    lte: (key: string, value: string) => {
      filters.push((row) => String(row[key]) <= value);
      return builder;
    },
    gt: (key: string, value: string) => {
      filters.push((row) => String(row[key]) > value);
      return builder;
    },
    gte: (key: string, value: string) => {
      filters.push((row) => String(row[key]) >= value);
      return builder;
    },
    maybeSingle: () => {
      single = true;
      return builder;
    },
    then: <T>(
      resolve: (result: { data: unknown; error: null | { code: string; message: string } }) => T,
    ) => {
      if (state.fail === `${table}:${mode}`)
        return Promise.resolve({
          data: null,
          error: { code: "XX000", message: "synthetic private database failure" },
        }).then(resolve);
      if (mode === "insert") {
        const key = String(body.key);
        if (state.claims.has(key))
          return Promise.resolve({
            data: null,
            error: { code: "23505", message: "duplicate" },
          }).then(resolve);
        state.claims.set(key, { ...body });
        return Promise.resolve({ data: null, error: null }).then(resolve);
      }
      const source =
        table === "appointments"
          ? state.rows
          : table === "appointment_reminders"
            ? state.reminders
            : [...state.claims.values()];
      let rows = source.filter((row) => filters.every((filter) => filter(row)));
      if (mode === "select" && ordem) {
        const { coluna, asc } = ordem;
        rows = [...rows].sort((a, b) => {
          const x = String(a[coluna]);
          const y = String(b[coluna]);
          const r = x === y ? String(a.id).localeCompare(String(b.id)) : x.localeCompare(y);
          return asc ? r : -r;
        });
      }
      if (mode === "select") rows = rows.slice(0, limite);
      if (mode === "update") rows.forEach((row) => Object.assign(row, body));
      if (mode === "delete") rows.forEach((row) => state.claims.delete(String(row.key)));
      return Promise.resolve({ data: single ? (rows[0] ?? null) : rows, error: null }).then(
        resolve,
      );
    },
  };
  return builder;
}
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: query } }));
vi.mock("@/lib/evolution.server", () => ({ sendTextForShop: state.send }));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: state.rate,
  getClientIp: () => "synthetic-loopback",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
import { Route as Reviews } from "@/routes/api/public/hooks/review-requests";
import { Route as Reminders } from "@/routes/api/public/hooks/barber-reminders";
type Post = (context: { request: Request }) => Promise<Response>;
const routes = {
  review: (Reviews.options.server as { handlers: { POST: Post } }).handlers.POST,
  reminder: (Reminders.options.server as { handlers: { POST: Post } }).handlers.POST,
};
const request = (secret = "qa-synthetic-cron") => ({
  request: new Request("https://qa.example.invalid/job", {
    method: "POST",
    headers: { "x-cron-secret": secret },
  }),
});
function appointment(
  kind: "review" | "reminder" = "review",
  id = "appointment-a",
  shop = "shop-a",
): Row {
  return {
    id,
    shop_id: shop,
    client_id: "client-a",
    status: kind === "review" ? "completed" : "confirmed",
    starts_at: new Date(Date.now() + (kind === "review" ? -3 : 8) * 3600000).toISOString(),
    review_request_sent_at: null,
    confirmation_sent_at: null,
    reminder_24h_sent_at: null,
    reminder_2h_sent_at: null,
    shops: { name: "QA", slug: "qa" },
    clients: { name: "Sintético", phone: "5511999990000" },
  };
}
beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "qa-synthetic-cron");
  state.rows = [appointment()];
  state.reminders = [];
  state.claims.clear();
  state.fail = "";
  state.send.mockReset().mockResolvedValue({ sent: true });
  state.rate.mockReset().mockResolvedValue({ allowed: true });
});
afterEach(() => vi.unstubAllEnvs());

describe("appointment messaging jobs delivery acknowledgement", () => {
  it("does not mark reviews sent after a thrown delivery and reports uncertainty", async () => {
    state.send.mockRejectedValue(new Error("synthetic private provider failure"));
    const response = await routes.review(request());
    expect(response.status).toBe(503);
    expect(state.rows[0].review_request_sent_at).toBeNull();
    expect(await response.text()).not.toContain("private provider");
  });
  it("does not mark reviews sent when the shop cannot send", async () => {
    state.send.mockResolvedValue({ sent: false, skipped: "no_instance" });
    await routes.review(request());
    expect(state.rows[0].review_request_sent_at).toBeNull();
  });
  it("allows only one concurrent review delivery", async () => {
    await Promise.all([routes.review(request()), routes.review(request())]);
    expect(state.send).toHaveBeenCalledOnce();
  });
  it.each(["review", "reminder"] as const)(
    "%s rejects authentication before database/provider work",
    async (kind) => {
      state.rows = [appointment(kind)];
      expect((await routes[kind](request("wrong"))).status).toBe(401);
      expect(state.rate).not.toHaveBeenCalled();
      expect(state.send).not.toHaveBeenCalled();
      expect(state.claims.size).toBe(0);
    },
  );
  it.each(["review", "reminder"] as const)(
    "%s reports query failure without exposing database details",
    async (kind) => {
      state.fail = "appointments:select";
      const response = await routes[kind](request());
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private database");
      expect(state.send).not.toHaveBeenCalled();
    },
  );
  it.each(["review", "reminder"] as const)(
    "%s keeps uncertain deliveries blocked across replay",
    async (kind) => {
      state.rows = [appointment(kind)];
      state.send.mockResolvedValue({
        sent: false,
        skipped: "send_error:synthetic-private-response",
      });
      expect((await routes[kind](request())).status).toBe(503);
      expect((await routes[kind](request())).status).toBe(503);
      expect(state.send).toHaveBeenCalledOnce();
      expect(state.send).toHaveBeenCalledWith("shop-a", expect.any(String), expect.any(String), {
        retries: 0,
      });
      const claim = [...state.claims.values()][0];
      expect(claim.expires_at).toBe("infinity");
      expect(claim.response_body).toMatchObject({ state: "delivery_uncertain" });
      expect(JSON.stringify(claim)).not.toContain("private-response");
      expect(JSON.stringify(claim)).not.toContain("5511999990000");
      expect(state.rows[0].review_request_sent_at).toBeNull();
      expect(state.rows[0].confirmation_sent_at).toBeNull();
    },
  );
  it("retries only a known failure before dispatch and marks after subsequent acknowledgement", async () => {
    state.send
      .mockResolvedValueOnce({ sent: false, skipped: "provider_not_configured" })
      .mockResolvedValueOnce({ sent: true });
    expect((await routes.review(request())).status).toBe(200);
    expect(state.claims.size).toBe(0);
    expect((await routes.review(request())).status).toBe(200);
    expect(state.rows[0].review_request_sent_at).toEqual(expect.any(String));
    expect((await routes.review(request())).status).toBe(200);
    expect(state.send).toHaveBeenCalledTimes(2);
  });
  it.each(["review", "reminder"] as const)(
    "%s preserves claim if an acknowledged delivery marker cannot be saved",
    async (kind) => {
      state.rows = [appointment(kind)];
      state.fail = "appointments:update";
      expect((await routes[kind](request())).status).toBe(503);
      expect([...state.claims.values()][0].response_body).toMatchObject({
        state: "provider_acknowledged",
      });
      state.fail = "";
      expect((await routes[kind](request())).status).toBe(503);
      expect(state.send).toHaveBeenCalledOnce();
    },
  );
  it("does not dispatch without a persisted claim and reports release/receipt failures", async () => {
    state.fail = "idempotency_keys:insert";
    expect((await routes.review(request())).status).toBe(503);
    expect(state.send).not.toHaveBeenCalled();
    state.fail = "idempotency_keys:delete";
    state.send.mockResolvedValueOnce({ sent: false, skipped: "not_connected" });
    expect((await routes.review(request())).status).toBe(503);
    expect(state.claims.size).toBe(1);
    state.claims.clear();
    state.fail = "idempotency_keys:update";
    state.send.mockResolvedValueOnce({ sent: true });
    expect((await routes.review(request())).status).toBe(503);
    expect(state.rows[0].review_request_sent_at).toBeNull();
  });
  it("deduplicates two concurrent reminder invocations and isolates different shops", async () => {
    state.rows = [appointment("reminder"), appointment("reminder", "appointment-b", "shop-b")];
    await Promise.all([routes.reminder(request()), routes.reminder(request())]);
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(state.claims.size).toBe(2);
    expect(state.rows.every((row) => typeof row.confirmation_sent_at === "string")).toBe(true);
    expect(
      [...state.claims.keys()].some((key) => key.includes(":shop-b:appointment-b:confirmation")),
    ).toBe(true);
  });
  it("leaves appointments without a destination unmarked and does not create a claim", async () => {
    state.rows[0].clients = { name: "Sint�tico", phone: null };
    expect((await routes.review(request())).status).toBe(200);
    expect(state.rows[0].review_request_sent_at).toBeNull();
    expect(state.claims.size).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("executes configured WhatsApp templates with durable per-template idempotency", async () => {
    const row = appointment("reminder");
    row.starts_at = new Date(Date.now() + 60 * 60_000).toISOString();
    row.confirmation_sent_at = new Date().toISOString();
    state.rows = [row];
    state.reminders = [
      {
        id: "reminder-custom-a",
        shop_id: "shop-a",
        active: true,
        channel: "whatsapp",
        offset_minutes: 60,
        template: "Oi {cliente}, seu horário na {barbearia} ({empresa}) é {hora}.",
      },
    ];

    const first = await routes.reminder(request());
    expect(first.status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    expect(state.send).toHaveBeenCalledWith(
      "shop-a",
      "5511999990000",
      expect.stringMatching(/^Oi Sintético, seu horário na QA \(QA\) é /),
      { retries: 0 },
    );
    expect([...state.claims.keys()]).toContain(
      "barber-appointment-delivery:v1:shop-a:appointment-a:custom_reminder:reminder-custom-a",
    );

    const second = await routes.reminder(request());
    expect(second.status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    expect((await second.json()).configured).toMatchObject({ replayed: 1, recoveryRequired: 0 });
  });

  it("percorre todas as configurações ativas, além de uma página (antes: só as 100 primeiras)", async () => {
    const row = appointment("reminder");
    row.starts_at = new Date(Date.now() + 60 * 60_000).toISOString();
    row.confirmation_sent_at = new Date().toISOString();
    state.rows = [row];
    state.reminders = Array.from({ length: 250 }, (_, i) => ({
      id: `reminder-${String(i).padStart(3, "0")}`,
      shop_id: "shop-a",
      active: true,
      channel: "whatsapp",
      offset_minutes: 60,
      template: `Lembrete ${i} para {cliente}`,
    }));

    const res = await routes.reminder(request());
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.configured).toMatchObject({ configurations: 250, sent: 250 });
    expect(corpo.pendentes).toBe(false);
    expect(state.send).toHaveBeenCalledTimes(250);
  });
  it("falha numa etapa não impede as outras: o lembrete de 2h sai mesmo com as configurações fora", async () => {
    const row = appointment("reminder");
    row.starts_at = new Date(Date.now() + 2 * 3600_000).toISOString();
    row.confirmation_sent_at = new Date().toISOString();
    state.rows = [row];
    state.fail = "appointment_reminders:select";

    const res = await routes.reminder(request());
    // a etapa que falhou pede recuperação (503), mas o lembrete de 2h saiu
    expect(res.status).toBe(503);
    const corpo = await res.json();
    expect(corpo.configured).toMatchObject({ falhou: true });
    expect(corpo.r2).toMatchObject({ sent: 1 });
    expect(state.send).toHaveBeenCalledOnce();
  });
});
