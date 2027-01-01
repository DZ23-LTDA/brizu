import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { UserContext } from "@/lib/loja/active-context";
import { assertAdminAccess, getContextualAdminRoles } from "@/lib/plataforma/rbac-matrix";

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

  it("o Início lê os atendimentos de hoje da loja ativa", () => {
    const dashboard = read("src/routes/_authenticated/admin/index.tsx");
    const leitura = read("src/lib/loja/inicio-hoje.ts");

    expect(dashboard).toContain("useAtendimentosDeHoje(shop?.id, user?.id, relogioDaLoja(shop))");
    expect(dashboard).toContain("<HojeNoInicio {...blocoDeHoje} />");
    expect(leitura).toContain("client:clients(name)");
    expect(leitura).toContain('.eq("shop_id", shopId)');
  });

  // o "profissional vê só os dele" é da RLS (tests/sql/agenda-leitura-do-profissional.sql);
  // no painel da gestão ele nem entra
  it("o papel profissional não abre o Início do painel", () => {
    const contexto = { kind: "admin", role: "professional" } as unknown as UserContext;

    expect(getContextualAdminRoles(["professional"], contexto)).toEqual([]);
    expect(assertAdminAccess(["professional"], "/admin")).toEqual({ ok: false, redirect: "/app" });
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
