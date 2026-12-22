import { describe, expect, it } from "vitest";

import { assertAdminAccess } from "@/lib/plataforma/rbac-matrix";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { ROTAS_SO_DA_PLATAFORMA, rotaSoDaPlataforma } from "@/lib/plataforma/rota-so-da-plataforma";

const OUTROS: AppRoleStr[] = ["owner", "admin", "manager", "reception", "user"];

describe("telas do painel que são só da plataforma", () => {
  it("cada rota da lista é aberta pelo super_admin e negada a todos os outros papéis", () => {
    for (const rota of ROTAS_SO_DA_PLATAFORMA) {
      expect(assertAdminAccess(["super_admin"], rota), rota).toEqual({ ok: true });
      for (const papel of OUTROS)
        expect(assertAdminAccess([papel], rota).ok, `${papel} em ${rota}`).toBe(false);
    }
  });

  it("reconhece a rota e as filhas dela, e só elas", () => {
    expect(rotaSoDaPlataforma("/admin/blog")).toBe(true);
    expect(rotaSoDaPlataforma("/admin/blog/novo")).toBe(true);
    expect(rotaSoDaPlataforma("/admin/blogueiros")).toBe(false);
    expect(rotaSoDaPlataforma("/admin/agenda")).toBe(false);
    expect(rotaSoDaPlataforma("/platform/health")).toBe(false);
  });
});
