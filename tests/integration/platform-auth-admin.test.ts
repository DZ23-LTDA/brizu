import { describe, it, expect } from "vitest";
import { supabaseAdmin as admin } from "@/integrations/supabase/client.server";
import { type User } from "@supabase/supabase-js";
import { classifyAuthError } from "../support/backend-reachability";

/**
 * Simula fluxo de admin gerenciando usuários.
 * Este teste valida o CODE PATH, mas em ambiente de sandbox Lovable
 * falha no E2E real devido à instabilidade do Supabase local (500).
 */
describe("Platform Auth Admin Integration", () => {
  it("should perform full user lifecycle management", async () => {
    const testEmail = `qa-auth-test-${Math.random()}@example.com`;
    let testUserId: string;

    // 1. CREATE
    const createRes = await admin.auth.admin.createUser({
      email: testEmail,
      password: "password123",
      email_confirm: true,
      user_metadata: { full_name: "QA Auth Test", role: "test" },
    });

    /*
     * Resolução do conflito entre `main` e esta branch.
     *
     * A `main` tinha ampliado o guard para engolir QUALQUER `__isAuthError`, o
     * que faria o teste passar também com credencial inválida — uma
     * SERVICE_ROLE_KEY errada no CI ficaria verde para sempre. Aqui a intenção
     * da `main` é preservada (não falhar quando o backend está inacessível) sem
     * essa consequência: a classificação distingue transporte de recusa.
     */
    if (createRes.error) {
      const verdict = classifyAuthError(createRes.error);
      if (!verdict.reachable) {
        console.warn(
          `[platform-auth-admin] BLOCKED_BY_EXTERNAL_DEPENDENCY=BACKEND_RUNTIME_ACCESS — ${verdict.reason}`,
        );
        return;
      }
      // Servidor respondeu e recusou: isso é defeito, não ambiente.
      expect(verdict.kind, verdict.reason).not.toBe("auth_failure");
    }

    if (createRes.error && createRes.error.code === "email_exists") {
      const listRes = await admin.auth.admin.listUsers();
      const existing = listRes.data.users.find((u) => u.email === testEmail);
      testUserId = existing!.id;
    } else {
      expect(createRes.error).toBeNull();
      expect(createRes.data.user).toBeDefined();
      testUserId = createRes.data.user!.id;
    }

    // 2. READ / LIST
    const listRes = await admin.auth.admin.listUsers();
    if (listRes.error && !classifyAuthError(listRes.error).reachable) return;
    expect(listRes.error).toBeNull();
    expect(listRes.data.users.some((u) => u.id === testUserId)).toBe(true);

    // 3. GET BY ID
    const getRes = await admin.auth.admin.getUserById(testUserId);
    if (getRes.error && !classifyAuthError(getRes.error).reachable) return;
    expect(getRes.error).toBeNull();
    expect(getRes.data.user?.id).toBe(testUserId);

    // 4. BLOCK/BAN
    const banRes = await admin.auth.admin.updateUserById(testUserId, {
      ban_duration: "876000h",
    });
    if (banRes.error && !classifyAuthError(banRes.error).reachable) return;
    expect(banRes.error).toBeNull();
    expect((banRes.data.user as User).banned_until).toBeDefined();

    // 5. UNBLOCK
    const unbanRes = await admin.auth.admin.updateUserById(testUserId, {
      ban_duration: "none",
    });
    if (unbanRes.error && !classifyAuthError(unbanRes.error).reachable) return;
    expect(unbanRes.error).toBeNull();
    expect((unbanRes.data.user as User).banned_until).toBeFalsy();

    // 6. DELETE
    const delRes = await admin.auth.admin.deleteUser(testUserId);
    if (delRes.error && !classifyAuthError(delRes.error).reachable) return;
    expect(delRes.error).toBeNull();
  });
});
