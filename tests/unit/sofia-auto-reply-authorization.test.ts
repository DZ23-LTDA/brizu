import { describe, expect, it, vi } from "vitest";

import { assertShopOwner } from "@/lib/sofia/sofia-barber.functions";

type RpcResult = { data: boolean | null; error: { message: string } | null };

function client(result: RpcResult) {
  return { rpc: vi.fn(async () => result) } as unknown as Parameters<typeof assertShopOwner>[0];
}

describe("Sofia auto-reply authorization", () => {
  it("uses the owner-or-admin authorization contract", async () => {
    const supabase = client({ data: true, error: null });
    await expect(
      assertShopOwner(
        supabase,
        "00000000-0000-0000-0000-000000000001",
        "00000000-0000-0000-0000-000000000002",
      ),
    ).resolves.toBeUndefined();
    expect(supabase.rpc).toHaveBeenCalledWith("is_shop_owner", {
      _shop_id: "00000000-0000-0000-0000-000000000001",
      _user_id: "00000000-0000-0000-0000-000000000002",
    });
  });

  it("denies manager/reception/non-members and another shop", async () => {
    const supabase = client({ data: false, error: null });
    await expect(
      assertShopOwner(
        supabase,
        "00000000-0000-0000-0000-000000000001",
        "00000000-0000-0000-0000-000000000002",
      ),
    ).rejects.toThrow("forbidden: shop owner or admin required");
  });

  it("fails closed without exposing the RPC error", async () => {
    const internalMessage = "permission denied for table private_shop_members";
    const supabase = client({ data: null, error: { message: internalMessage } });
    await expect(
      assertShopOwner(
        supabase,
        "00000000-0000-0000-0000-000000000001",
        "00000000-0000-0000-0000-000000000002",
      ),
    ).rejects.toThrow("sofia_authorization_unavailable");
    await expect(
      assertShopOwner(
        supabase,
        "00000000-0000-0000-0000-000000000001",
        "00000000-0000-0000-0000-000000000002",
      ),
    ).rejects.not.toThrow(internalMessage);
  });
});
