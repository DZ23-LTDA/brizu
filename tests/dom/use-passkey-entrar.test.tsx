import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  beginAuth: vi.fn(),
  finishAuth: vi.fn(),
  startAuthentication: vi.fn(),
  setSession: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@simplewebauthn/browser", () => ({
  browserSupportsWebAuthn: () => true,
  platformAuthenticatorIsAvailable: async () => true,
  startRegistration: vi.fn(),
  startAuthentication: m.startAuthentication,
}));
vi.mock("@/lib/conta/passkeys.functions", () => ({
  beginPasskeyRegistration: vi.fn(),
  finishPasskeyRegistration: vi.fn(),
  beginPasskeyAuthentication: m.beginAuth,
  finishPasskeyAuthentication: m.finishAuth,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { setSession: m.setSession } },
}));

import { usePasskey } from "@/hooks/use-passkey";

describe("usePasskey().signIn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.beginAuth.mockResolvedValue({ challenge: "c" });
    m.startAuthentication.mockResolvedValue({ id: "cred" });
    m.finishAuth.mockResolvedValue({
      ok: true,
      email: "a@b.c",
      access_token: "acesso",
      refresh_token: "renovacao",
    });
    m.setSession.mockResolvedValue({ error: null });
  });

  it("guarda a sessão que o servidor abriu", async () => {
    const { result } = renderHook(() => usePasskey());
    await expect(result.current.signIn()).resolves.toEqual({ email: "a@b.c" });
    expect(m.setSession).toHaveBeenCalledTimes(1);
    expect(m.setSession.mock.calls[0][0]).toStrictEqual({
      access_token: "acesso",
      refresh_token: "renovacao",
    });
  });

  it("erro do Auth ao guardar vira erro do login", async () => {
    m.setSession.mockResolvedValue({ error: new Error("token has expired or is invalid") });
    const { result } = renderHook(() => usePasskey());
    await expect(result.current.signIn()).rejects.toThrow("token has expired or is invalid");
  });

  it("chave recusada pelo servidor não abre sessão", async () => {
    m.finishAuth.mockResolvedValue({ ok: false, error: "Esta chave não está em nenhuma conta" });
    const { result } = renderHook(() => usePasskey());
    await expect(result.current.signIn()).rejects.toThrow("Esta chave não está em nenhuma conta");
    expect(m.setSession).not.toHaveBeenCalled();
  });
});
