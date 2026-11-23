import { describe, expect, it } from "vitest";

import { permissoes, politicas } from "../support/schema-brizu";

// Antes: conferia o texto da migração legada 20261009110000_shared_whatsapp_content_owner_rbac.
// Agora: confere as mesmas regras no estado final do banco do Brizu (formato pg_dump,
// em que `FOR ALL` fica implícito e auth.uid() aparece como `( SELECT auth.uid() AS uid)`).
const SUPER_ADMIN = "public.has_role(( SELECT auth.uid() AS uid), 'super_admin'::public.app_role)";
const TABELAS = ["whatsapp_templates", "whatsapp_auto_replies"] as const;

describe("WhatsApp templates and automatic replies RBAC migration", () => {
  it.each(TABELAS)("removes member-wide writes and keeps member reads on %s", (table) => {
    const doTabela = politicas(`public.${table}`);
    const leitura = doTabela.filter(
      (p) => p.includes("FOR SELECT TO authenticated") && !p.includes("RESTRICTIVE"),
    );
    expect(leitura).toHaveLength(1);
    expect(leitura[0]).toContain("public.is_shop_member(");

    // escrita (FOR ALL implícito) só para o dono principal
    const escrita = doTabela.filter((p) => !/ FOR (SELECT|INSERT|UPDATE|DELETE) /.test(p));
    expect(escrita).toHaveLength(1);
    expect(escrita[0]).toContain("public.is_shop_primary_owner(");
    expect(escrita[0]).not.toContain("is_shop_member");
  });

  it("allows platform super-admins without opening writes to ordinary members", () => {
    for (const table of TABELAS) {
      const doTabela = politicas(`public.${table}`);
      expect(doTabela).toHaveLength(5); // leitura + dono + 3 travas de plano
      for (const politica of doTabela) {
        expect(politica).toContain(SUPER_ADMIN);
      }
      const dono = doTabela.find((p) => p.includes("owner manage"));
      expect(dono).toBeDefined();
      expect(dono).not.toMatch(/is_shop_owner\s*\(/);
      expect(dono).not.toContain("is_shop_member");
    }
  });

  it("restores authenticated CRUD grants and keeps plan gates restrictive", () => {
    for (const table of TABELAS) {
      expect(permissoes(`ON TABLE public.${table} TO authenticated`)).toEqual([
        `GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.${table} TO authenticated;`,
      ]);
    }
    const gates = TABELAS.flatMap((t) => politicas(`public.${t}`)).filter((p) =>
      /^CREATE POLICY dz23_write_gate_(insert|update|delete) /.test(p),
    );
    expect(gates).toHaveLength(6);
    for (const gate of gates) {
      expect(gate).toContain("AS RESTRICTIVE");
      expect(gate).toContain("public.dz23_can_write(shop_id)");
      expect(gate).toContain(SUPER_ADMIN);
      expect(gate).not.toContain("FOR SELECT");
    }
  });
});
