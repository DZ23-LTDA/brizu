import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { permissoes, SCHEMA_INICIAL } from "../support/schema-brizu";

const read = (path: string) => readFileSync(path, "utf8");

describe("Barber operational integrity", () => {
  it("routes review requests to the page that contains the review form", () => {
    const job = read("src/routes/api/public/hooks/review-requests.ts");
    const profile = read("src/routes/$slug.tsx");

    // origem pela fonte única (correção 2); o caminho é a página da loja (/:slug)
    expect(job).toContain("${origemDoSite()}/${a.shops.slug}#avaliar");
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
    // Antes: texto da migração legada 20261009180000_barber_operational_rbac_integrity.
    // Agora: as mesmas regras no estado final do banco do Brizu.
    const migration = SCHEMA_INICIAL;

    expect(migration).toContain("public.is_shop_manager(shop_id, auth.uid())");
    expect(migration).toContain("public.is_shop_staff(shop_id, auth.uid())");
    // a política antiga (qualquer membro lia a fila de espera) não existe mais
    expect(migration).not.toContain('CREATE POLICY "members read waiting"');
    expect(migration).toContain('CREATE POLICY "staff read waiting"');
    expect(migration).toContain('CREATE POLICY "managers manage reminders"');
    expect(migration).toContain('CREATE POLICY "business_hours managers update"');
    expect(migration).toContain("manager_may_only_change_owner_reply");
    // NPS: o navegador só lê
    expect(permissoes("ON TABLE public.nps_responses TO authenticated")).toEqual([
      "GRANT SELECT ON TABLE public.nps_responses TO authenticated;",
    ]);
    // is_shop_manager: fechada para PUBLIC/visitante; só logado (políticas) e servidor
    const gerente = permissoes("FUNCTION public.is_shop_manager(_shop_id uuid, _user_id uuid)");
    expect(gerente).toContain(
      "REVOKE ALL ON FUNCTION public.is_shop_manager(_shop_id uuid, _user_id uuid) FROM PUBLIC;",
    );
    expect(gerente.some((l) => l.endsWith(" TO anon;"))).toBe(false);
  });

  it("shows actual tenant-scoped appointments for the dashboard three-hour window", () => {
    const dashboard = read("src/routes/_authenticated/admin/index.tsx");

    expect(dashboard).toContain("threeHoursFromNow");
    expect(dashboard).toContain("client:clients(name)");
    expect(dashboard).toContain('.eq("shop_id", shop.id)');
    // só agendamentos em aberto (tabela única de estados: EM_ABERTO = pending, confirmed)
    expect(dashboard).toContain('.in("status", [...EM_ABERTO])');
    expect(dashboard).toContain('from "@/lib/estados-agendamento"');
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
