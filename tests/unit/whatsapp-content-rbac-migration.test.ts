import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "supabase/migrations/20261009110000_shared_whatsapp_content_owner_rbac.sql",
  "utf8",
);

describe("WhatsApp templates and automatic replies RBAC migration", () => {
  it.each(["whatsapp_templates", "whatsapp_auto_replies"])(
    "removes member-wide writes and keeps member reads on %s",
    (table) => {
      expect(migration).toContain(`ON public.${table}`);
      expect(migration).toMatch(
        new RegExp(`ON public\\.${table}\\s+FOR SELECT TO authenticated[\\s\\S]*?is_shop_member`),
      );
      expect(migration).toMatch(
        new RegExp(
          `ON public\\.${table}\\s+FOR ALL TO authenticated[\\s\\S]*?is_shop_primary_owner`,
        ),
      );
    },
  );

  it("allows platform super-admins without opening writes to ordinary members", () => {
    expect(
      migration.match(/has_role\(auth\.uid\(\), 'super_admin'::public\.app_role\)/g),
    ).toHaveLength(14);
    const ownerPolicies = migration.match(
      /CREATE POLICY "whatsapp (?:templates|auto replies) owner manage"[\s\S]*?;/g,
    );
    expect(ownerPolicies).toHaveLength(2);
    for (const policy of ownerPolicies ?? []) {
      expect(policy).toContain("is_shop_primary_owner");
      expect(policy).not.toMatch(/is_shop_owner\s*\(/);
      expect(policy).not.toContain("is_shop_member");
    }
  });

  it("restores authenticated CRUD grants and keeps plan gates restrictive", () => {
    expect(migration).toMatch(
      /GRANT SELECT, INSERT, UPDATE, DELETE\s+ON TABLE public\.whatsapp_templates, public\.whatsapp_auto_replies\s+TO authenticated;/,
    );
    const gates = migration.match(
      /CREATE POLICY dz23_write_gate_(?:insert|update|delete)\s+ON public\.whatsapp_(?:templates|auto_replies)[\s\S]*?;/g,
    );
    expect(gates).toHaveLength(6);
    for (const gate of gates ?? []) {
      expect(gate).toContain("AS RESTRICTIVE");
      expect(gate).toContain("dz23_can_write(shop_id)");
      expect(gate).toContain("has_role(auth.uid(), 'super_admin'::public.app_role)");
      expect(gate).not.toContain("FOR SELECT");
    }
  });
});
