import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  reconcileCalendarEvents,
  watchProfessionalCalendar,
} from "@/lib/google/google-calendar.server";

type Row = Record<string, unknown>;
type Call = {
  table: string;
  action: string;
  payload?: Row;
  filters: Array<[string, string, unknown]>;
};
const db = vi.hoisted(() => ({
  travaPerdida: false,
  rows: {} as Record<string, Row[]>,
  calls: [] as Call[],
  failures: {} as Record<string, "error" | "empty">,
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: vi.fn().mockResolvedValue({ calendar_id: "primary" }),
  getValidAccessToken: vi.fn().mockResolvedValue("synthetic-token"),
  iniciarEnvioGoogle: vi.fn().mockResolvedValue("envio-1"),
  terminarEnvioGoogle: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    // trava da releitura (supabase/migrations/20261124001330): sempre livre aqui
    rpc: async (nome: string, args: Record<string, unknown> = {}) => {
      // Gravações da releitura (mesmo contrato das funções do banco): a trava
      // confere no mesmo comando; db.failures simula erro/ACK vazio.
      if (nome === "brizu_aplicar_bloqueio_google") {
        const action = args._existente ? "update" : "upsert";
        const payload = {
          id: args._id,
          shop_id: args._shop_id,
          professional_id: args._professional_id,
          starts_at: args._starts_at,
          ends_at: args._ends_at,
          title: args._title,
          reason: args._reason,
        };
        db.calls.push({ table: "barber_schedule_blocks", action, filters: [], payload } as never);
        if (db.travaPerdida) return { data: null, error: { message: "calendar_trava_perdida" } };
        const falha = db.failures[`barber_schedule_blocks:${action}`];
        if (falha === "error") return { data: null, error: { message: "synthetic-db-failure" } };
        if (falha === "empty") return { data: null, error: null };
        const rows = (db.rows.barber_schedule_blocks ??= []);
        const atual = rows.find((r) => r.id === payload.id);
        if (action === "update") {
          if (
            !atual ||
            atual.shop_id !== payload.shop_id ||
            atual.professional_id !== payload.professional_id ||
            atual.reason !== payload.reason
          )
            return { data: null, error: null };
          Object.assign(atual, payload);
        } else if (!atual) rows.push({ ...payload });
        else Object.assign(atual, payload);
        return { data: payload.id, error: null };
      }
      if (nome === "brizu_remover_bloqueios_google") {
        const ids = (args._ids as unknown[]) ?? [];
        db.calls.push({
          table: "barber_schedule_blocks",
          action: "delete",
          filters: [],
          payload: args,
        } as never);
        if (db.travaPerdida) return { data: null, error: { message: "calendar_trava_perdida" } };
        const falha = db.failures["barber_schedule_blocks:delete"];
        if (falha === "error") return { data: null, error: { message: "synthetic-db-failure" } };
        if (falha === "empty") return { data: [], error: null };
        const rows = db.rows.barber_schedule_blocks ?? [];
        const apagar = rows.filter(
          (r) =>
            ids.includes(r.id) &&
            r.shop_id === args._shop_id &&
            r.professional_id === args._professional_id &&
            String(r.reason ?? "").startsWith("gcal:") &&
            String(r.ends_at) > String(args._time_min) &&
            String(r.starts_at) < String(args._time_max),
        );
        db.rows.barber_schedule_blocks = rows.filter((r) => !apagar.includes(r));
        return { data: apagar.map((r) => r.id), error: null };
      }
      if (nome === "brizu_gravar_canal_google") {
        // mesmo contrato da função do banco (migração 20261124001330)
        const falha = db.failures["professional_calendar_tokens:update"];
        db.calls.push({
          table: "professional_calendar_tokens",
          action: "update",
          filters: [],
          payload: args,
        } as never);
        if (falha === "error") return { data: null, error: { message: "falha simulada" } };
        if (falha === "empty") return { data: null, error: null };
        const linha = (db.rows.professional_calendar_tokens ?? []).find(
          (r) =>
            r.professional_id === args._professional_id &&
            r.provider === "google" &&
            r.state === "CONNECTED" &&
            (r.refresh_token_enc ?? null) === (args._conexao ?? null) &&
            (r.gcal_channel_id ?? null) === (args._canal_anterior ?? null),
        );
        if (!linha) return { data: null, error: null };
        Object.assign(linha, {
          gcal_channel_id: args._canal,
          gcal_resource_id: args._recurso,
          gcal_expiration: args._expira,
          gcal_reler_pendente: true,
        });
        return { data: linha.professional_id, error: null };
      }
      return {
        data:
          nome === "brizu_iniciar_releitura_google"
            ? "trava-1"
            : nome === "brizu_manter_releitura_google",
        error: null,
      };
    },
    from: (table: string) => {
      const call: Call = { table, action: "select", filters: [] };
      let single = false;
      let range: [number, number] | undefined;
      let limit = Infinity;
      const query: Record<string, unknown> = {};
      for (const method of ["eq", "neq", "gt", "lt", "like", "in", "is"])
        query[method] = (column: string, value: unknown) => {
          call.filters.push([method, column, value]);
          return query;
        };
      query.select = query.order = query.abortSignal = () => query;
      query.range = (start: number, end: number) => {
        range = [start, end];
        return query;
      };
      query.limit = (value: number) => {
        limit = value;
        return query;
      };
      query.single = query.maybeSingle = () => {
        single = true;
        return query;
      };
      for (const action of ["insert", "upsert", "update", "delete"])
        query[action] = (payload?: Row) => {
          call.action = action;
          call.payload = payload;
          return query;
        };
      query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
        db.calls.push(call);
        const failure = db.failures[`${table}:${call.action}`];
        let selected = (db.rows[table] ?? []).filter((row) =>
          call.filters.every(([op, column, value]) => {
            if (op === "eq") return row[column] === value;
            if (op === "neq") return row[column] !== value;
            if (op === "is") return (row[column] ?? null) === value;
            if (op === "gt") return String(row[column]) > String(value);
            if (op === "lt") return String(row[column]) < String(value);
            if (op === "like")
              return String(row[column]).startsWith(String(value).replace(/%$/u, ""));
            return (value as unknown[]).includes(row[column]);
          }),
        );
        if (range) selected = selected.slice(range[0], range[1] + 1);
        selected = selected.slice(0, limit);
        if (failure !== "error") {
          if (call.action === "upsert" || call.action === "insert") {
            const row = { ...call.payload };
            const rows = (db.rows[table] ??= []);
            const index = rows.findIndex((item) => item.id === row.id);
            if (index === -1) rows.push(row);
            else rows[index] = row;
            selected = [row];
          } else if (call.action === "update")
            for (const row of selected) Object.assign(row, call.payload);
          else if (call.action === "delete")
            db.rows[table] = db.rows[table].filter((row) => !selected.includes(row));
        }
        return Promise.resolve({
          data:
            failure === "error"
              ? null
              : single
                ? failure === "empty"
                  ? null
                  : (selected[0] ?? null)
                : failure === "empty"
                  ? []
                  : selected,
          error: failure === "error" ? { message: "synthetic-db-failure" } : null,
        }).then(resolve, reject);
      };
      return query;
    },
  },
}));
const fetcher = vi.fn<typeof fetch>();
const now = "2026-09-30T12:00:00.000Z";
/** id do atendimento gravado como marca no evento criado pelo Brizu */
const MARCA = "0a1b2c3d-0000-4000-8000-000000000001";
const event = (id = "event-1") => ({
  id,
  summary: "Consulta médica privada",
  start: { dateTime: "2026-10-01T10:00:00Z" },
  end: { dateTime: "2026-10-01T11:00:00Z" },
});
const block = (id: string, overrides: Row = {}) => ({
  id,
  reason: `gcal:${id}`,
  shop_id: "shop-a",
  professional_id: "pro-a",
  starts_at: "2026-10-01T10:00:00.000Z",
  ends_at: "2026-10-01T11:00:00.000Z",
  ...overrides,
});
const page = (items: unknown[], nextPageToken?: string, timeZone = "UTC") =>
  new Response(
    JSON.stringify({
      kind: "calendar#events",
      etag: "synthetic-etag",
      timeZone,
      items,
      nextPageToken,
      nextSyncToken: nextPageToken ? undefined : "synthetic-sync-token",
    }),
  );
const writes = () => db.calls.filter((call) => call.action !== "select");
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  db.rows = {
    professionals: [{ id: "pro-a", shop_id: "shop-a" }],
    barber_schedule_blocks: [],
    appointments: [],
    professional_calendar_tokens: [
      { professional_id: "pro-a", provider: "google", state: "CONNECTED" },
    ],
  };
  db.calls = [];
  db.travaPerdida = false;
  db.failures = {};
  vi.stubEnv("GOOGLE_CALENDAR_WEBHOOK_SECRET", "synthetic-webhook-secret");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe("complete scoped reconciliation", () => {
  it("desconexão em andamento: a importação não começa (nem lê a agenda, nem grava)", async () => {
    const api = await import("@/lib/quest/google-calendar-api.server");
    vi.mocked(api.iniciarEnvioGoogle).mockResolvedValueOnce(null);
    expect(await reconcileCalendarEvents("pro-a")).toEqual({ ok: false, count: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(writes()).toHaveLength(0);
  });

  it("accepts omitted empty items only with a complete collection envelope", async () => {
    fetcher.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          kind: "calendar#events",
          etag: "etag",
          timeZone: "UTC",
          nextSyncToken: "complete",
        }),
      ),
    );
    expect(await reconcileCalendarEvents("pro-a")).toEqual({ ok: true, count: 0 });
  });
  it("resolves all-day busy blocks in the calendar zone with exclusive end", async () => {
    fetcher.mockResolvedValueOnce(
      page(
        [{ id: "all-day", start: { date: "2026-10-01" }, end: { date: "2026-10-02" } }],
        undefined,
        "America/Sao_Paulo",
      ),
    );
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks[0]).toMatchObject({
      starts_at: "2026-10-01T03:00:00.000Z",
      ends_at: "2026-10-02T03:00:00.000Z",
    });
  });
  it.each([
    { start: { date: "2026-10-01" }, end: { dateTime: "2026-10-02T00:00:00Z" } },
    {
      start: { date: "2026-10-01", dateTime: "2026-10-01T00:00:00Z" },
      end: { date: "2026-10-02" },
    },
    { start: { dateTime: "2026-10-01T25:00:00" }, end: { dateTime: "2026-10-02T00:00:00Z" } },
  ])("rejects inconsistent event interval before any write %j", async (interval) => {
    fetcher.mockResolvedValueOnce(page([{ id: "bad-interval", ...interval }]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
    expect(writes()).toHaveLength(0);
  });
  it("rejects missing or inconsistent collection timezone before writes", async () => {
    for (const timeZone of [undefined, "Invalid/Timezone"]) {
      fetcher.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            kind: "calendar#events",
            etag: "etag",
            timeZone,
            items: [],
            nextSyncToken: "complete",
          }),
        ),
      );
      expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
      expect(writes()).toHaveLength(0);
    }
    fetcher
      .mockResolvedValueOnce(page([event()], "next", "UTC"))
      .mockResolvedValueOnce(page([], undefined, "America/Sao_Paulo"));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
    expect(writes()).toHaveLength(0);
  });
  it("uses the same scoped UUID for two concurrent first imports", async () => {
    fetcher.mockImplementation(async () => page([event()]));
    const results = await Promise.all([
      reconcileCalendarEvents("pro-a"),
      reconcileCalendarEvents("pro-a"),
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    const upserts = writes().filter((call) => call.action === "upsert");
    expect(upserts).toHaveLength(2);
    expect(upserts[0].payload?.id).toBe(upserts[1].payload?.id);
    expect(db.rows.barber_schedule_blocks).toHaveLength(1);
  });
  it("persists private busy intervals in schedule blocks, never invalid appointment status", async () => {
    fetcher.mockResolvedValueOnce(page([event()]));
    expect(await reconcileCalendarEvents("pro-a")).toEqual({ ok: true, count: 1 });
    const saved = db.rows.barber_schedule_blocks[0];
    expect(saved).toMatchObject({
      shop_id: "shop-a",
      professional_id: "pro-a",
      reason: "gcal:event-1",
      title: "Indisponível — Agenda pessoal",
    });
    expect(JSON.stringify(saved)).not.toContain("Consulta médica");
    // GOOGLE_BUSY_PRIVACY: nada do evento do Google além do intervalo e do id
    expect(saved).not.toHaveProperty("summary");
    expect(saved).not.toHaveProperty("description");
    expect(saved).not.toHaveProperty("location");
    expect(saved).not.toHaveProperty("status");
    expect(writes().every((call) => call.table === "barber_schedule_blocks")).toBe(true);
  });
  it("reads page two before writes and preserves its event", async () => {
    db.rows.barber_schedule_blocks = [block("event-2")];
    fetcher
      .mockResolvedValueOnce(page([event()], "page-two"))
      .mockImplementationOnce(async (request) => {
        expect(writes()).toHaveLength(0);
        expect(new URL(String(request)).searchParams.get("pageToken")).toBe("page-two");
        return page([event("event-2")]);
      });
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks).toHaveLength(2);
    expect(writes().some((call) => call.action === "delete")).toBe(false);
  });
  it("continues an empty page when nextPageToken exists", async () => {
    fetcher.mockResolvedValueOnce(page([], "next")).mockResolvedValueOnce(page([event()]));
    expect((await reconcileCalendarEvents("pro-a")).count).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    {},
    { kind: "calendar#events" },
    { kind: "calendar#events", items: null },
    {
      kind: "calendar#events",
      items: [{ id: "bad", start: { dateTime: "invalid" }, end: { dateTime: now } }],
    },
  ])("rejects malformed snapshot %j before writes", async (body) => {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(body)));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
    expect(writes()).toHaveLength(0);
  });
  it("preserves blocks if a later page fails", async () => {
    db.rows.barber_schedule_blocks = [block("preserve")];
    fetcher
      .mockResolvedValueOnce(page([event()], "next"))
      .mockResolvedValueOnce(new Response("failure", { status: 503 }));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
    expect(writes()).toHaveLength(0);
    expect(db.rows.barber_schedule_blocks).toHaveLength(1);
  });
  it("rejects repeated page tokens", async () => {
    fetcher.mockResolvedValueOnce(page([], "repeat")).mockResolvedValueOnce(page([], "repeat"));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(writes()).toHaveLength(0);
  });
  it.each(["professionals", "barber_schedule_blocks", "appointments"])(
    "does not mutate after %s read failure",
    async (table) => {
      fetcher.mockResolvedValueOnce(page([event()]));
      db.failures[`${table}:select`] = "error";
      expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
      expect(writes()).toHaveLength(0);
    },
  );
  it("cleans only stale Google blocks overlapping this shop/professional window", async () => {
    db.rows.barber_schedule_blocks = [
      block("stale"),
      block("future", {
        starts_at: "2027-02-01T00:00:00.000Z",
        ends_at: "2027-02-02T00:00:00.000Z",
      }),
      block("old", { starts_at: "2026-08-01T00:00:00.000Z", ends_at: "2026-08-02T00:00:00.000Z" }),
      block("other-shop", { shop_id: "shop-b" }),
      block("other-pro", { professional_id: "pro-b" }),
      block("manual", { reason: "manual" }),
    ];
    fetcher.mockResolvedValueOnce(page([]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks.map((row) => row.id)).toEqual([
      "future",
      "old",
      "other-shop",
      "other-pro",
      "manual",
    ]);
  });
  it("paginates database blocks beyond one page", async () => {
    db.rows.barber_schedule_blocks = Array.from({ length: 501 }, (_, index) =>
      block(`old-${index}`),
    );
    fetcher.mockResolvedValueOnce(page([]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks).toHaveLength(0);
    expect(
      db.calls.filter(
        (call) => call.table === "barber_schedule_blocks" && call.action === "select",
      ),
    ).toHaveLength(2);
  });
  it("does not treat other-shop/professional appointments as owned events", async () => {
    db.rows.appointments = [
      {
        google_event_id: "event-1",
        status: "confirmed",
        shop_id: "shop-b",
        professional_id: "pro-a",
      },
      {
        google_event_id: "event-1",
        status: "confirmed",
        shop_id: "shop-a",
        professional_id: "pro-b",
      },
    ];
    fetcher.mockResolvedValueOnce(page([event()]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks).toHaveLength(1);
  });
  it("skips owned, cancelled and transparent events", async () => {
    db.rows.appointments = [
      {
        google_event_id: "event-1",
        status: "confirmed",
        shop_id: "shop-a",
        professional_id: "pro-a",
      },
    ];
    fetcher.mockResolvedValueOnce(
      page([
        event(),
        { id: "cancelled", status: "cancelled" },
        { ...event("free"), transparency: "transparent" },
      ]),
    );
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(writes()).toHaveLength(0);
  });
  const cancelado = (extra: Row = {}): Row => ({
    id: MARCA,
    google_event_id: "event-1",
    status: "canceled",
    shop_id: "shop-a",
    professional_id: "pro-a",
    starts_at: "2026-10-01T10:00:00+00:00",
    ends_at: "2026-10-01T11:00:00+00:00",
    ...extra,
  });
  const marcado = (id = "event-1") => ({
    ...event(id),
    extendedProperties: { private: { brizu_agendamento: MARCA } },
  });
  it("atendimento cancelado ainda no Google: não vira bloqueio, e o bloqueio criado antes por engano sai", async () => {
    db.rows.appointments = [cancelado()];
    db.rows.barber_schedule_blocks = [block("event-1"), block("pessoal")];
    fetcher.mockResolvedValueOnce(page([event(), event("pessoal")]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    // o compromisso pessoal de verdade continua ocupando o horário
    expect(db.rows.barber_schedule_blocks.map((r) => r.reason)).toEqual(["gcal:pessoal"]);
  });
  it("evento de atendimento cancelado com OUTRO horário no Google: pode ser pessoal, o bloqueio fica", async () => {
    db.rows.appointments = [cancelado({ ends_at: "2026-10-01T10:30:00+00:00" })];
    db.rows.barber_schedule_blocks = [block("event-1")];
    fetcher.mockResolvedValueOnce(page([event()]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks.map((r) => r.reason)).toEqual(["gcal:event-1"]);
  });
  it.each([
    ["id do evento ainda não gravado", { google_event_id: null, status: "confirmed" }],
    ["passado a outro profissional", { google_event_id: "novo", professional_id: "pro-b" }],
  ])("a marca do Brizu reconhece o evento: %s", async (_caso, extra) => {
    db.rows.appointments = [cancelado(extra)];
    fetcher.mockResolvedValueOnce(page([marcado()]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(writes()).toHaveLength(0);
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get("fields")).toContain(
      "extendedProperties/private",
    );
  });
  it.each([
    ["de outra loja", { shop_id: "shop-b", google_event_id: "outro" }],
    [
      "copiada para outro horário",
      { google_event_id: "outro", starts_at: "2026-10-02T10:00:00+00:00" },
    ],
  ])("marca %s não libera o horário", async (_caso, extra) => {
    db.rows.appointments = [cancelado(extra)];
    fetcher.mockResolvedValueOnce(page([marcado()]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks.map((r) => r.reason)).toEqual(["gcal:event-1"]);
  });
  it("preserves one stable primary key on repeat", async () => {
    fetcher.mockResolvedValueOnce(page([event()])).mockResolvedValueOnce(page([event()]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    const id = db.rows.barber_schedule_blocks[0].id;
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(true);
    expect(db.rows.barber_schedule_blocks).toHaveLength(1);
    expect(db.rows.barber_schedule_blocks[0].id).toBe(id);
  });
  it("trava perdida (fencing): o banco recusa gravar e a releitura não vale", async () => {
    db.travaPerdida = true;
    db.rows.barber_schedule_blocks = [block("antigo")];
    fetcher.mockResolvedValueOnce(page([event()]));
    expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
    // nada gravado nem apagado: o bloqueio antigo continua, nenhum novo
    expect(db.rows.barber_schedule_blocks.map((r) => r.reason)).toEqual(["gcal:antigo"]);
  });
  it.each(["upsert", "update", "delete"])("rejects %s error/empty ACK", async (action) => {
    for (const failure of ["error", "empty"] as const) {
      db.calls = [];
      db.rows.barber_schedule_blocks = action === "upsert" ? [] : [block("event-1")];
      db.failures = { [`barber_schedule_blocks:${action}`]: failure };
      fetcher.mockResolvedValueOnce(page(action === "delete" ? [] : [event()]));
      expect((await reconcileCalendarEvents("pro-a")).ok).toBe(false);
      expect(writes().filter((call) => call.action === action)).toHaveLength(1);
    }
  });
});
describe("watch acknowledgement", () => {
  const arrange = (override: Row = {}) =>
    fetcher.mockImplementationOnce(async (_url, options) => {
      const request = JSON.parse(String(options?.body));
      return new Response(
        JSON.stringify({
          id: request.id,
          resourceId: "resource-test",
          expiration: String(Date.now() + 86400000),
          ...override,
        }),
      );
    });
  it("confirms channel/resource/expiry and database ACK", async () => {
    arrange();
    const result = await watchProfessionalCalendar("pro-a");
    expect(result.ok).toBe(true);
    expect(fetcher.mock.calls[0][0]).toBe(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events/watch",
    );
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({
      token: expect.any(String),
      type: "web_hook",
      params: { ttl: "604800" },
    });
    expect(db.rows.professional_calendar_tokens[0].gcal_channel_id).toBe(result.channelId);
  });
  it("accepts numeric expiration with a confirmed future deadline", async () => {
    arrange({ expiration: Date.now() + 86400000 });
    expect((await watchProfessionalCalendar("pro-a")).ok).toBe(true);
  });
  it.each([{ id: "wrong" }, { resourceId: "" }, { expiration: "invalid" }, { expiration: "1" }])(
    "rejects invalid receipt %j",
    async (override) => {
      arrange(override);
      expect((await watchProfessionalCalendar("pro-a")).ok).toBe(false);
      expect(writes()).toHaveLength(0);
      // o Google pode ter criado o canal: com resourceId válido, cancela
      const cancelou = fetcher.mock.calls.some(([u]) => String(u).endsWith("/channels/stop"));
      const temResource = !("resourceId" in override) || Boolean(override.resourceId);
      expect(cancelou).toBe(temResource);
    },
  );
  it("rejects persistence error", async () => {
    arrange();
    db.failures["professional_calendar_tokens:update"] = "error";
    expect(await watchProfessionalCalendar("pro-a")).toMatchObject({
      ok: false,
      reason: "watch_receipt_persistence_failed",
    });
    // ambíguo, mas a releitura do registro confirma que não é o canal novo:
    // cancela o novo (não deixa canal sobrando)
    const urls = fetcher.mock.calls.map(([x]) => String(x));
    expect(urls.some((x) => x.endsWith("/channels/stop"))).toBe(true);
  });
  it("erro ao gravar E ao reler o registro: não cancela o canal novo (pode ser o que vale)", async () => {
    arrange();
    db.failures["professional_calendar_tokens:update"] = "error";
    db.failures["professional_calendar_tokens:select"] = "error";
    expect(await watchProfessionalCalendar("pro-a")).toMatchObject({ ok: false });
    const urls = fetcher.mock.calls.map(([x]) => String(x));
    expect(urls.some((x) => x.endsWith("/channels/stop"))).toBe(false);
  });
  it("conexão mudou durante o POST (nenhuma linha gravada): cancela o canal e não grava", async () => {
    arrange();
    db.failures["professional_calendar_tokens:update"] = "empty";
    expect(await watchProfessionalCalendar("pro-a")).toMatchObject({
      ok: false,
      reason: "watch_conexao_mudou",
    });
    const urls = fetcher.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.endsWith("/channels/stop"))).toBe(true);
  });
});
