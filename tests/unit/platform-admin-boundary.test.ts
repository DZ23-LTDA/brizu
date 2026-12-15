import { describe, expect, it, vi } from "vitest";
import { assertPlatformAdmin } from "@/lib/quest/auth-api.server";
import { assertAdminAccess, getContextualAdminRoles } from "@/lib/plataforma/rbac-matrix";
import { filtrarNavPorAcesso, flatten, NAV } from "@/components/admin-nav-items";

function contextWithRole(role: string | null, aal = "aal2") {
  const maybeSingle = vi.fn().mockResolvedValue({
    data: role ? { role } : null,
    error: null,
  });
  const eqRole = vi.fn().mockReturnValue({ maybeSingle });
  const eqUser = vi.fn().mockReturnValue({ eq: eqRole });
  const select = vi.fn().mockReturnValue({ eq: eqUser });
  const from = vi.fn().mockReturnValue({ select });

  return {
    ctx: { userId: "user-1", supabase: { from }, claims: { aal } },
    eqRole,
  };
}

describe("fronteira de administrador da plataforma", () => {
  it("na API aceita somente super_admin e filtra o papel antes de maybeSingle", async () => {
    const superAdmin = contextWithRole("super_admin");
    await expect(assertPlatformAdmin(superAdmin.ctx as never)).resolves.toBeUndefined();
    expect(superAdmin.eqRole).toHaveBeenCalledWith("role", "super_admin");

    // REQ-TOTP-05: super_admin sem o segundo fator (aal1) também é recusado
    const semMfa = contextWithRole("super_admin", "aal1");
    await expect(assertPlatformAdmin(semMfa.ctx as never)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });

    const shopAdmin = contextWithRole("admin");
    await expect(assertPlatformAdmin(shopAdmin.ctx as never)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("na interface impede admin/owner de loja de abrir o blog institucional", () => {
    expect(assertAdminAccess(["admin"], "/admin/blog")).toEqual({
      ok: false,
      redirect: "/admin",
    });
    expect(assertAdminAccess(["owner"], "/admin/blog")).toEqual({
      ok: false,
      redirect: "/admin",
    });
    expect(assertAdminAccess(["super_admin"], "/admin/blog")).toEqual({ ok: true });
  });

  it("alinha a edição de conteúdo do WhatsApp ao proprietário primário", () => {
    for (const role of ["reception", "manager", "admin"] as const) {
      expect(assertAdminAccess([role], "/admin/whatsapp-templates")).toEqual({
        ok: false,
        redirect: "/admin",
      });
    }

    for (const role of ["owner", "super_admin"] as const) {
      expect(assertAdminAccess([role], "/admin/whatsapp-templates")).toEqual({ ok: true });
    }

    // decisão de 02/12/2026: a recepção não conecta o WhatsApp (número, QR, teste)
    expect(assertAdminAccess(["reception"], "/admin/whatsapp")).toEqual({
      ok: false,
      redirect: "/admin",
    });
  });

  it("não exibe o editor de conteúdo a papéis recusados pela RLS", () => {
    for (const role of ["reception", "manager", "admin"] as const) {
      const semEditor = flatten(filtrarNavPorAcesso(NAV, [role]));
      expect(semEditor.map(({ to }) => to)).not.toContain("/admin/whatsapp-templates");
    }

    const ownerNav = flatten(filtrarNavPorAcesso(NAV, ["owner"]));
    expect(ownerNav.map(({ to }) => to)).toContain("/admin/whatsapp-templates");
  });

  it("não eleva a recepção com um papel privilegiado de outro contexto", () => {
    const receptionRoles = getContextualAdminRoles(["admin", "reception"], {
      key: "admin:reception:barber-1",
      kind: "admin",
      role: "reception",
      shopId: "barber-1",
      label: "Barber QA (Recepção)",
      path: "/admin",
    });

    expect(receptionRoles).toEqual(["reception"]);
    expect(assertAdminAccess(receptionRoles, "/admin/servicos")).toEqual({
      ok: false,
      redirect: "/admin",
    });
    expect(assertAdminAccess(receptionRoles, "/admin/clientes/client-1")).toEqual({ ok: true });
    expect(flatten(filtrarNavPorAcesso(NAV, receptionRoles)).map(({ to }) => to)).not.toContain(
      "/admin/servicos",
    );
  });
});
