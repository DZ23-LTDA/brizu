/**
 * Logout do push nativo (PLANO-BRIZU R16): unregisterDeviceToken desativa o
 * token pela RPC desativar_token_aparelho (migração 20261124002120), com a mesma
 * trava por token do registro. Nunca grava direto na tabela (authenticated não
 * pode mais e o servidor não deve, para não sair da fila do token).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: estado.rpc, from: estado.from },
}));

import { unregisterDeviceToken } from "@/lib/realtime/push-orchestration.server";

beforeEach(() => {
  estado.rpc.mockReset();
  estado.from.mockReset();
});

describe("unregisterDeviceToken", () => {
  it("chama a RPC com a trava do token, com o token e a conta, e devolve true", async () => {
    estado.rpc.mockResolvedValue({ data: 1, error: null });
    await expect(unregisterDeviceToken("aparelho-xyz", "conta-1")).resolves.toBe(true);
    expect(estado.rpc).toHaveBeenCalledWith("desativar_token_aparelho", {
      p_token: "aparelho-xyz",
      p_user: "conta-1",
    });
    expect(estado.from).not.toHaveBeenCalled();
  });

  it("devolve false se a RPC falhar, sem cair para gravação direta", async () => {
    estado.rpc.mockResolvedValue({ data: null, error: { message: "falhou" } });
    await expect(unregisterDeviceToken("aparelho-xyz", "conta-1")).resolves.toBe(false);
    expect(estado.from).not.toHaveBeenCalled();
  });
});
