import { describe, expect, it } from "vitest";
import { flatten, filtrarNavPorAcesso, NAV } from "@/components/admin-nav-items";
import { assertAdminAccess } from "@/lib/plataforma/rbac-matrix";
import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "@/lib/sofia/sofia-telas-internas";

/**
 * I1/F2: até o I1 fechar, as telas internas da Sofia no painel não aparecem no menu,
 * a recepção não as abre nem por URL direta, e dona e equipe que as abrirem veem
 * "Em breve". Ao fechar o I1, a chave volta a true e a trava é decidida de novo.
 */

const ROTAS = ["/admin/sofia-impacto", "/admin/sofia/qualquer-conversa"];

describe("telas internas da Sofia no painel", () => {
  it("a chave está desligada até o I1 fechar", () => {
    expect(TELAS_INTERNAS_DA_SOFIA_LIBERADAS).toBe(false);
  });

  it("nenhum papel vê item de Sofia no menu", () => {
    for (const papel of ["owner", "admin", "manager", "reception", "super_admin"] as const) {
      const itens = flatten(filtrarNavPorAcesso(NAV, [papel])).map((l) => l.to);
      expect(
        itens.filter((to) => to.startsWith("/admin/sofia")),
        papel,
      ).toEqual([]);
    }
  });

  it("recepção é mandada de volta ao painel, por URL direta também", () => {
    for (const rota of ROTAS) {
      expect(assertAdminAccess(["reception"], rota), rota).toEqual({
        ok: false,
        redirect: "/admin",
      });
    }
  });

  it("profissional nem entra no painel", () => {
    for (const rota of ROTAS) {
      expect(assertAdminAccess(["professional"], rota).ok, rota).toBe(false);
    }
  });

  it("dona, administrador e gerente abrem a rota (veem 'Em breve')", () => {
    for (const papel of ["owner", "admin", "manager"] as const) {
      for (const rota of ROTAS)
        expect(assertAdminAccess([papel], rota).ok, `${papel} ${rota}`).toBe(true);
    }
  });
});
