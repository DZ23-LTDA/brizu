import { describe, expect, it, vi } from "vitest";

import { logoutWithLocalCleanup } from "@/lib/conta/logout";
import { assertRoleSourcesAvailable } from "@/lib/plataforma/rbac.functions";
import { recoverFailedRoute } from "@/lib/infra/route-error-recovery";

describe("recuperação de UX", () => {
  it("limpa estado local mesmo quando o logout remoto falha", async () => {
    const clearLocalState = vi.fn();
    const result = await logoutWithLocalCleanup({
      signOut: vi.fn().mockResolvedValue({ error: new Error("offline") }),
      clearLocalState,
    });

    expect(result).toEqual({ ok: false });
    expect(clearLocalState).toHaveBeenCalledOnce();
  });

  it("invalida os dados da rota antes de resetar o error boundary", async () => {
    const order: string[] = [];
    await recoverFailedRoute({
      invalidate: async () => order.push("invalidate"),
      reset: () => order.push("reset"),
    });
    expect(order).toEqual(["invalidate", "reset"]);
  });

  it("reseta o boundary mesmo quando a invalidação falha", async () => {
    const reset = vi.fn();
    await expect(
      recoverFailedRoute({
        invalidate: vi.fn().mockRejectedValue(new Error("offline")),
        reset,
      }),
    ).rejects.toThrow("offline");
    expect(reset).toHaveBeenCalledOnce();
  });

  it("não converte erro de uma fonte RBAC em lista vazia", () => {
    expect(() =>
      assertRoleSourcesAvailable([{ error: null }, { error: { message: "database unavailable" } }]),
    ).toThrow("Não foi possível verificar suas permissões agora.");
    expect(() => assertRoleSourcesAvailable([{ error: null }])).not.toThrow();
  });
});
