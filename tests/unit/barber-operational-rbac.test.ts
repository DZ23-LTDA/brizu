import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("Barber operational integrity", () => {
  it("routes review requests to the page that contains the review form", () => {
    const job = read("src/routes/api/public/hooks/review-requests.ts");
    const profile = read("src/routes/b.$shopSlug.tsx");

    expect(job).toContain("/b/${a.shops.slug}#avaliar");
    expect(job).not.toContain("/barbearia/${a.shops.slug}#avaliar");
    expect(profile).toContain('id="avaliar"');
  });

  it("executes only the reminder channel implemented by the server", () => {
    const page = read("src/routes/_authenticated/admin/lembretes.tsx");
    const job = read("src/routes/api/public/hooks/barber-reminders.ts");

    expect(page).toContain('{ value: "whatsapp", label: "WhatsApp" }');
    expect(page).not.toContain('{ value: "email", label: "E-mail" }');
    expect(page).not.toContain('{ value: "sms", label: "SMS" }');
    expect(job).toContain('.from("appointment_reminders")');
    expect(job).toContain('kind: "custom_reminder"');
    expect(job).toContain("reminderId: reminder.id");
  });

  it("uses role-aware RLS and prevents administrative rating tampering", () => {
    const migration = read(
      "supabase/migrations/20261009180000_barber_operational_rbac_integrity.sql",
    );

    expect(migration).toContain("public.is_shop_manager(shop_id, auth.uid())");
    expect(migration).toContain("public.is_shop_staff(shop_id, auth.uid())");
    expect(migration).toContain('DROP POLICY IF EXISTS "members read waiting"');
    expect(migration).toContain('CREATE POLICY "staff read waiting"');
    expect(migration).toContain('CREATE POLICY "managers manage reminders"');
    expect(migration).toContain('CREATE POLICY "business_hours managers update"');
    expect(migration).toContain("manager_may_only_change_owner_reply");
    expect(migration).toContain(
      "REVOKE INSERT, UPDATE, DELETE ON TABLE public.nps_responses FROM authenticated",
    );
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.is_shop_manager(uuid, uuid)");
  });

  it("shows actual tenant-scoped appointments for the dashboard three-hour window", () => {
    const dashboard = read("src/routes/_authenticated/admin/index.tsx");

    expect(dashboard).toContain("threeHoursFromNow");
    expect(dashboard).toContain("client:clients(name)");
    expect(dashboard).toContain('.eq("shop_id", shop.id)');
    expect(dashboard).toContain('.in("status", ["pending", "confirmed"])');
    expect(dashboard).toContain("stats.nextAppointments.map");
  });

  it("creates waiting-list records with the required client and valid database statuses", () => {
    const page = read("src/routes/_authenticated/admin/fila.tsx");

    expect(page).toContain('name: "client_id"');
    expect(page).toContain('defaults={{ status: "waiting" }}');
    expect(page).toContain('{ value: "accepted", label: "Aceita" }');
    expect(page).toContain('{ value: "declined", label: "Recusada" }');
    expect(page).not.toContain('{ value: "scheduled"');
  });

  it("requires packages to reference real active services", () => {
    const page = read("src/routes/_authenticated/admin/pacotes.tsx");

    expect(page).toContain('.from("services")');
    expect(page).toContain('.eq("shop_id", shop.id)');
    expect(page).toContain('name: "service_ids"');
    expect(page).toContain('type: "multiselect"');
    expect(page).toContain("required: true");
  });
});
