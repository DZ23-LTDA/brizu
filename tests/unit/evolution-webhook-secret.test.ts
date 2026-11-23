import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  shop: { data: { id: "shop-1", whatsapp_instance_name: null }, error: null } as {
    data: { id: string; whatsapp_instance_name: string | null } | null;
    error: { message: string } | null;
  },
  persistedSecret: null as string | null,
  rpcError: null as { message: string; code?: string } | null,
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "shops") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => db.shop }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: async (name: string, args: { _shop_id: string }) => {
      db.rpc(name, args);
      if (db.rpcError) return { data: null, error: db.rpcError };
      db.persistedSecret ??= "atomic-secret-stored-in-db";
      return { data: db.persistedSecret, error: null };
    },
  },
}));

import { ensureShopWebhookSecret } from "@/lib/evolution.functions";

describe("Evolution webhook secret", () => {
  beforeEach(() => {
    db.shop = { data: { id: "shop-1", whatsapp_instance_name: null }, error: null };
    db.persistedSecret = null;
    db.rpcError = null;
    vi.clearAllMocks();
  });

  it("falha fechado quando a loja não existe", async () => {
    db.shop.data = null;

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_shop_not_found",
    );
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("falha fechado quando o lookup da loja falha", async () => {
    db.shop.error = { message: "db unavailable" };

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_shop_lookup_failed",
    );
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("não devolve secret efêmero quando o RPC atômico falha", async () => {
    db.rpcError = { message: "write rejected" };

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_secret_persist_failed",
    );
    expect(db.rpc).toHaveBeenCalledWith("get_or_create_evolution_webhook_secret", {
      _shop_id: "shop-1",
    });
  });

  it("falha fechado quando o RPC não devolve um segredo válido", async () => {
    db.persistedSecret = "short";

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_secret_persist_failed",
    );
  });

  it("chamadores repetidos recebem o mesmo segredo persistido que irá no header", async () => {
    // A concorrência real (duas sessões bloqueadas na mesma linha da loja) é
    // exercitada pelo contrato PG17; aqui verificamos o contrato do chamador.
    const first = await ensureShopWebhookSecret("dz23_shop1", "shop-1");
    const second = await ensureShopWebhookSecret("dz23_shop1", "shop-1");

    expect(first).toBe("atomic-secret-stored-in-db");
    expect(second).toBe(db.persistedSecret);
    expect(`Bearer ${second}`).toBe(`Bearer ${db.persistedSecret}`);
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

  it("rejeita vínculo persistido com outra instância", async () => {
    db.shop.data = { id: "shop-1", whatsapp_instance_name: "bound-instance" };

    await expect(ensureShopWebhookSecret("orphan-instance", "shop-1")).rejects.toThrow(
      "evolution_webhook_instance_mismatch",
    );
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
