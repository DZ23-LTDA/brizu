import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "supabase/migrations/20261009170000_shared_security_advisor_hardening.sql",
  "utf8",
);
const sqlContract = readFileSync("supabase/tests/security_advisor_hardening_contract.sql", "utf8");

const internalTables = [
  "beauty_schedule_write_guard",
  "beauty_services_write_guard",
  "beauty_team_write_guard",
  "blog_generation_runs",
  "evolution_instances",
  "google_busy_intervals",
  "google_calendar_connections",
  "google_connect_invites",
  "idempotency_keys",
  "passkey_challenges",
  "rate_limit_buckets",
  "sofia_dispatch_outbox",
  "tenant_credentials",
  "wa_otp_codes",
  "webhook_events",
] as const;

describe("shared security advisor hardening migration", () => {
  it("removes the detailed readiness oracle while retaining the public boolean wrapper", () => {
    expect(migration).toMatch(
      /REVOKE EXECUTE ON FUNCTION public\.shop_ready_for_bookings\(uuid\)\s+FROM PUBLIC, anon, authenticated/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.shop_ready_for_bookings\(uuid\)\s+TO service_role/,
    );
    expect(migration).toContain("public.dz23_shop_ready_for_booking(uuid)");
    expect(migration).toContain("SECURITY_ADVISOR_PUBLIC_READINESS_WRAPPER_BLOCKED");
  });

  it("revokes every browser table privilege without revoking backend roles", () => {
    expect(internalTables).toHaveLength(15);
    for (const table of internalTables) {
      expect(migration).toContain(`'${table}'`);
      expect(sqlContract).toContain(`'${table}'`);
    }
    expect(migration).toContain(
      "'REVOKE ALL PRIVILEGES ON TABLE %s FROM PUBLIC, anon, authenticated'",
    );
    expect(migration).not.toContain("FROM PUBLIC, anon, authenticated, service_role");
    expect(migration).toContain("has_table_privilege(role_name, table_oid, privilege_name)");
  });

  it("is idempotent and tolerates internal tables absent from a clean vertical schema", () => {
    expect(migration).toContain("table_oid := to_regclass");
    expect(migration).toContain("IF table_oid IS NULL THEN");
    expect(migration).not.toMatch(/CREATE POLICY/);
    expect(sqlContract).toContain("ROLLBACK;");
  });
});
