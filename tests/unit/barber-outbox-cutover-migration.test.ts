import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  join(
    process.cwd(),
    "supabase",
    "migrations",
    "20261119110000_barber_outbox_consumer_cutover.sql",
  ),
  "utf8",
);

describe("Barber outbox consumer cutover migration", () => {
  it("fails closed when either Vault secret is absent", () => {
    expect(migration).toContain("Vault secret CRON_SECRET is missing");
    expect(migration).toContain("Vault secret BARBER_HOOK_BASE_URL is missing");
  });

  it("does not replay stale WhatsApp events", () => {
    expect(migration).toContain("stale_before_barber_outbox_cutover");
    expect(migration).toContain("INSERT INTO public.dead_letter_events");
    expect(migration).toContain("o.channel = 'whatsapp'");
    expect(migration).toContain("o.status = 'PENDING'");
    expect(migration).toContain("status = 'DEAD_LETTER'");
  });

  it("schedules the protected consumer once per minute", () => {
    expect(migration).toContain("cron.unschedule('barber-outbox-process')");
    expect(migration).toContain("cron.schedule(");
    expect(migration).toContain("'barber-outbox-process'");
    expect(migration).toContain("'* * * * *'");
    expect(migration).toContain("'/api/cron/outbox-process'");
    expect(migration).toContain("'Authorization', 'Bearer '");
  });
});
