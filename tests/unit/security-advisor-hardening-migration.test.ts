import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { migracao, permissoes } from "../support/schema-brizu";

// Antes: conferia o texto da migração legada 20261009170000_shared_security_advisor_hardening.
// Agora: a parte do "oráculo de prontidão" é conferida no estado final (schema inicial),
// e a revogação das 15 tabelas internas está na migração própria do Brizu, que a aplica
// de verdade (na produção ela não tinha surtido efeito; conferido no backup de 2026-11-23).
const migration = migracao("20261124000200_brizu_tabelas_internas_so_servidor.sql");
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
    // oráculo detalhado (diz o que falta na loja): só o servidor
    expect(permissoes("FUNCTION public.shop_ready_for_bookings(_shop_id uuid)")).toEqual([
      "REVOKE ALL ON FUNCTION public.shop_ready_for_bookings(_shop_id uuid) FROM PUBLIC;",
      "GRANT ALL ON FUNCTION public.shop_ready_for_bookings(_shop_id uuid) TO service_role;",
    ]);
    // embrulho público que só responde sim/não: aberto ao site
    const wrapper = permissoes("FUNCTION public.dz23_shop_ready_for_booking(_shop_id uuid)");
    expect(wrapper).toContain(
      "GRANT ALL ON FUNCTION public.dz23_shop_ready_for_booking(_shop_id uuid) TO anon;",
    );
    expect(wrapper).toContain(
      "GRANT ALL ON FUNCTION public.dz23_shop_ready_for_booking(_shop_id uuid) TO authenticated;",
    );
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
    // mais 2 na mesma situação (RLS sem política, acesso de logado), achadas no schema final
    expect(migration).toContain("'evolution_instance_operation_leases'");
    expect(migration).toContain("'whatsapp_delivery_outbox'");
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
