import { beforeEach, expect, it } from "vitest";
import { logoutWithLocalCleanup } from "@/lib/conta/logout";
import { CONTINUAR_CONVITE, guardarConvite, tokenDoConvite } from "@/lib/loja/convite-guardado";

/** Num aparelho compartilhado, quem entra depois não encontra o convite de equipe de quem saiu. */
beforeEach(() => localStorage.clear());

it.each([
  ["saiu", { error: null }],
  ["o servidor não confirmou a saída", { error: new Error("fora") }],
])("%s: o convite de equipe guardado no aparelho é apagado", async (_, resposta) => {
  guardarConvite("equipe", "token-do-convite");
  expect(tokenDoConvite("equipe", CONTINUAR_CONVITE)).toBe("token-do-convite");
  await logoutWithLocalCleanup({ signOut: async () => resposta, clearLocalState: () => {} });
  expect(tokenDoConvite("equipe", CONTINUAR_CONVITE)).toBeNull();
});
