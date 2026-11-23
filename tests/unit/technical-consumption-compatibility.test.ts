import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("compatibilidade da conclusão atômica com consumo técnico", () => {
  it("remove a conclusão direta das duas telas operacionais", () => {
    for (const route of [
      "src/routes/_authenticated/admin/agenda.tsx",
      "src/routes/_authenticated/admin/hoje.tsx",
    ]) {
      const source = read(route);
      expect(source).toContain("setAppointmentStatusServer");
      expect(source).not.toMatch(/from\(["']appointments["']\)\.update\(\{\s*status\s*\}\)/);
    }
  });

  it("permite ao profissional concluir o próprio atendimento pela operação atômica", () => {
    const source = read("src/routes/_authenticated/professional.agenda.tsx");
    expect(source).toContain("setAppointmentStatusServer");
    expect(source).toContain('status: "completed"');
    expect(source).toContain("Concluir atendimento das");
    expect(source).not.toMatch(/from\(["']appointments["']\)\.update\(\{\s*status/);
  });

  it("torna o cartão da agenda diária acionável e expõe as ações do atendimento", () => {
    const source = read("src/routes/_authenticated/admin/agenda.tsx");
    expect(source).toContain("onApptClick={setSelectedAppointmentId}");
    expect(source).toContain("Detalhes do atendimento");
    expect(source).toContain("<ApptCard");
  });

  it("mantém a conclusão e a baixa dentro de uma operação de servidor", () => {
    const source = read("src/lib/consumption.functions.ts");
    expect(source).toContain("complete_appointment_with_consumption");
    expect(source).toContain("replace_service_consumption_templates");
    expect(source).toContain("context.userId");
    expect(source).toContain("LEGACY_COMPLETED");
    expect(source).toContain("INSUFFICIENT_STOCK");
  });

  it("protege escrita direta e bloqueia conclusão autenticada fora do contrato", () => {
    const migration = read(
      "supabase/migrations/20260921090000_shared_technical_consumption_contract.sql",
    );
    const hardening = read("supabase/migrations/20260921100000_harden_direct_completion_guard.sql");
    expect(migration).toContain("appointment_consumption_runs");
    expect(migration).toContain("appointments_require_atomic_completion");
    expect(migration).toContain("complete_via_server_operation");
    expect(migration).toContain("legacy_completed_without_consumption");
    expect(migration).toMatch(
      /REVOKE INSERT, UPDATE, DELETE ON public\.service_consumption_templates[\s\S]*authenticated/,
    );
    expect(migration).toContain("pg_advisory_xact_lock");
    expect(migration).toContain("dz23-consumption:");
    expect(migration).not.toContain("barber-consumption:");
    expect(migration).not.toContain("beauty-consumption:");
    expect(migration).toContain("ORDER BY t.product_id");
    expect(hardening).toContain("request.jwt.claim.role");
    expect(hardening).toContain("request.jwt.claims");
    expect(hardening).toContain("current_user = 'authenticated'");
    expect(hardening).toContain("direct_completion_guard_hardening_verification_failed");
  });

  it("oferece configuração real da ficha técnica por serviço", () => {
    const source = read("src/routes/_authenticated/admin/servicos.tsx");
    const catalog = read("supabase/migrations/20260921110000_shared_inventory_service_catalog.sql");
    expect(source).toContain("Ficha técnica de");
    expect(source).toContain("replaceConsumptionTemplates");
    expect(source).toContain("listInventoryItems");
    expect(source).toContain("list_services_inventory_admin");
    expect(source).toContain('activeCtx?.role === "manager"');
    expect(catalog).toContain("public.can_manage_inventory(_shop_id)");
    expect(catalog).toContain("public.is_shop_owner(_shop_id, auth.uid())");
    expect(catalog).toContain("ELSE NULL::numeric");
    expect(catalog).toMatch(
      /REVOKE ALL ON FUNCTION public\.list_services_inventory_admin\(uuid\) FROM PUBLIC, anon/,
    );
  });

  it("fecha o editor salvo sem atualizar estado depois da desmontagem", () => {
    const source = read("src/routes/_authenticated/admin/servicos.tsx");
    const success = source.indexOf("saved = true;");
    const guardedReset = source.indexOf("if (!saved) setSaving(false);");
    const close = source.indexOf("if (saved) onSaved();");

    expect(success).toBeGreaterThan(-1);
    expect(guardedReset).toBeGreaterThan(success);
    expect(close).toBeGreaterThan(guardedReset);
    expect(source).not.toContain("onSaved();\n    } catch");
  });

  it("descarta carregamentos da agenda que terminam depois da navegação", () => {
    const source = read("src/routes/_authenticated/admin/agenda.tsx");

    expect(source).toContain("const mountedRef = useRef(false);");
    expect(source).toContain("const appointmentsLoadVersionRef = useRef(0);");
    expect(source).toContain("const blocksLoadVersionRef = useRef(0);");
    expect(source).toContain("if (!shop || !mountedRef.current) return;");
    expect(source).toContain(
      "if (!mountedRef.current || requestVersion !== appointmentsLoadVersionRef.current) return;",
    );
    expect(source).toContain(
      "if (!mountedRef.current || requestVersion !== blocksLoadVersionRef.current) return;",
    );
    expect(source).toContain("if (mountedRef.current) setSelectedAppointmentId(null);");
  });
});
