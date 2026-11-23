import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  allowed: true,
  accessError: null as { message: string } | null,
  shop: { id: "shop-1", whatsapp_instance_name: null as string | null } as {
    id: string;
    whatsapp_instance_name: string | null;
  } | null,
  shopError: null as { message: string } | null,
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (name: string, args: Record<string, string>) => {
      db.rpc(name, args);
      return { data: db.allowed, error: db.accessError };
    },
    from: (table: string) => {
      if (table !== "shops") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: db.shop, error: db.shopError }) }),
        }),
      };
    },
  },
}));

import { resolveEvolutionShopAccess } from "@/lib/evolution.functions";

describe("Evolution provider binding authorization", () => {
  beforeEach(() => {
    db.allowed = true;
    db.accessError = null;
    db.shop = { id: "shop-1", whatsapp_instance_name: null };
    db.shopError = null;
    vi.clearAllMocks();
  });

  it("permite o fluxo create sem vínculo e não inventa nome vindo do cliente", async () => {
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true)).resolves.toEqual({
      ok: true,
      shopId: "shop-1",
      instanceName: null,
    });
  });

  it("bloqueia logout/history/status mutável quando a loja não tem vínculo", async () => {
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "no_instance",
    });
  });

  it("resolve exclusivamente a instância persistida da loja", async () => {
    db.shop = { id: "shop-1", whatsapp_instance_name: "tenant-bound-instance" };

    const result = await resolveEvolutionShopAccess("owner-1", "shop-1", true, true);

    expect(result).toEqual({
      ok: true,
      shopId: "shop-1",
      instanceName: "tenant-bound-instance",
    });
    expect(JSON.stringify(result)).not.toContain("orphan-instance");
  });

  it("falha fechado quando RBAC ou lookup da loja falham", async () => {
    db.allowed = false;
    await expect(resolveEvolutionShopAccess("attacker", "shop-1", false, true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });

    db.allowed = true;
    db.shopError = { message: "db unavailable" };
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });
  });
});
