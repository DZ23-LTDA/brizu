import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  join(
    process.cwd(),
    "supabase",
    "migrations",
    "20261119112000_barber_outbox_stale_queue_finalize.sql",
  ),
  "utf8",
);

describe("Barber outbox finalization migration", () => {
  it("requires both Vault entries before touching the scheduler", () => {
    expect(migration).toContain("Vault secret CRON_SECRET is missing");
    expect(migration).toContain("Vault secret BARBER_HOOK_BASE_URL is missing");
  });

  it("quarantines every old pending event instead of replaying it", () => {
    expect(migration).toContain("WHERE o.status = 'PENDING'");
    expect(migration).toContain("INSERT INTO public.dead_letter_events");
    expect(migration).toContain("stale_before_barber_outbox_consumer_activation");
    expect(migration).toContain("status = 'DEAD_LETTER'");
  });

  it("activates only the authenticated once-per-minute consumer", () => {
    expect(migration).toContain("cron.unschedule('barber-outbox-process')");
    expect(migration).toContain("cron.schedule(");
    expect(migration).toContain("'barber-outbox-process'");
    expect(migration).toContain("'* * * * *'");
    expect(migration).toContain("'/api/cron/outbox-process'");
    expect(migration).toContain("'Authorization', 'Bearer '");
  });
});
