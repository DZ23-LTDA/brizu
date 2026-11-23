import { afterEach, expect, it, vi } from "vitest";
import { checkRateLimit } from "@/lib/rate-limit.server";

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let failedDeleteTable: string | null = null;
let failedSelectTable: string | null = null;

function query(table: string) {
  let operation: "select" | "delete" = "select";
  const filters: Array<(row: Row) => boolean> = [];
  const builder = {
    select: () => builder,
    delete: () => {
      operation = "delete";
      return builder;
    },
    lt: (column: string, limit: string) => {
      filters.push((row) => String(row[column]) < limit);
      return builder;
    },
    in: (column: string, values: unknown[]) => {
      filters.push((row) => values.includes(row[column]));
      return builder;
    },
    not: (column: string, operator: string, value: unknown) => {
      if (operator !== "is" || value !== null) throw new Error("unexpected filter");
      filters.push((row) => row[column] !== null);
      return builder;
    },
    then: <T>(resolve: (value: { count: number; error: { message: string } | null }) => T) => {
      const rows = tables[table] ?? [];
      const matched = rows.filter((row) => filters.every((filter) => filter(row)));
      const error =
        (operation === "delete" && failedDeleteTable === table) ||
        (operation === "select" && failedSelectTable === table)
          ? { message: "synthetic write failed" }
          : null;
      if (operation === "delete" && !error) {
        tables[table] = rows.filter((row) => !matched.includes(row));
      }
      return Promise.resolve({ count: matched.length, error }).then(resolve);
    },
  };
  return builder;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (table: string) => query(table) },
}));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  getClientIp: () => "qa-client",
  tooManyRequests: vi.fn(),
}));
vi.mock("@/lib/quest/secrets.server", () => ({
  timingSafeEqualStr: (actual: string, expected: string) => actual === expected,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { Route } from "../../src/routes/api/public/hooks/platform-cleanup";

const post = (
  Route.options.server as {
    handlers: { POST: (input: { request: Request }) => Promise<Response> };
  }
).handlers.POST;

afterEach(() => {
  delete process.env.PLATFORM_CLEANUP_SECRET;
  failedDeleteTable = null;
  failedSelectTable = null;
  vi.mocked(checkRateLimit).mockClear();
});

it("preserves unexpired, unfinished and recent idempotency keys", async () => {
  process.env.PLATFORM_CLEANUP_SECRET = "qa-synthetic-token";
  const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
  const daysAhead = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
  tables.idempotency_keys = [
    {
      key: "expired-complete",
      created_at: daysAgo(40),
      expires_at: daysAgo(1),
      response_status: 200,
    },
    { key: "still-valid", created_at: daysAgo(40), expires_at: daysAhead(1), response_status: 200 },
    { key: "unfinished", created_at: daysAgo(40), expires_at: daysAgo(1), response_status: null },
    { key: "recent", created_at: daysAgo(1), expires_at: daysAgo(1), response_status: 200 },
  ];
  tables.payment_provider_events = [];
  tables.whatsapp_audit_logs = [];

  const response = await post({
    request: new Request("https://qa.example.invalid/api/public/hooks/platform-cleanup", {
      method: "POST",
      headers: { Authorization: "Bearer qa-synthetic-token" },
    }),
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { idempotencyKeys: 1 } });
  expect(tables.idempotency_keys.map((row) => row.key)).toEqual([
    "still-valid",
    "unfinished",
    "recent",
  ]);
});

it("rejects missing and incorrect secrets without consuming the authenticated cron limit", async () => {
  const request = (authorization?: string) =>
    new Request("https://qa.example.invalid/api/public/hooks/platform-cleanup", {
      method: "POST",
      headers: authorization ? { Authorization: authorization } : {},
    });

  expect((await post({ request: request() })).status).toBe(503);
  process.env.PLATFORM_CLEANUP_SECRET = "qa-synthetic-token";
  expect((await post({ request: request("Bearer wrong-token") })).status).toBe(401);
  expect(vi.mocked(checkRateLimit)).toHaveBeenCalledWith(
    "platform-cleanup:unauth:qa-client",
    10,
    60,
  );
  expect(vi.mocked(checkRateLimit)).not.toHaveBeenCalledWith("platform-cleanup:global", 10, 60);
});

it("reports a failed cleanup with HTTP 503 so response monitoring can detect it", async () => {
  process.env.PLATFORM_CLEANUP_SECRET = "qa-synthetic-token";
  failedDeleteTable = "idempotency_keys";
  tables.idempotency_keys = [
    {
      key: "expired-complete",
      created_at: new Date(Date.now() - 40 * 86400000).toISOString(),
      expires_at: new Date(Date.now() - 86400000).toISOString(),
      response_status: 200,
    },
  ];
  tables.payment_provider_events = [];
  tables.whatsapp_audit_logs = [];

  const response = await post({
    request: new Request("https://qa.example.invalid/api/public/hooks/platform-cleanup", {
      method: "POST",
      headers: { Authorization: "Bearer qa-synthetic-token" },
    }),
  });

  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false });
  expect(tables.idempotency_keys).toHaveLength(1);
});

it("reports a failed count with HTTP 503", async () => {
  process.env.PLATFORM_CLEANUP_SECRET = "qa-synthetic-token";
  failedSelectTable = "idempotency_keys";
  tables.idempotency_keys = [];
  tables.payment_provider_events = [];
  tables.whatsapp_audit_logs = [];

  const response = await post({
    request: new Request("https://qa.example.invalid/api/public/hooks/platform-cleanup", {
      method: "POST",
      headers: { Authorization: "Bearer qa-synthetic-token" },
    }),
  });

  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false });
});
