import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  beginAuth: vi.fn(),
  finishAuth: vi.fn(),
  startAuthentication: vi.fn(),
  verifyOtp: vi.fn(),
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
  supabase: { auth: { verifyOtp: m.verifyOtp } },
}));

import { usePasskey } from "@/hooks/use-passkey";

describe("usePasskey().signIn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.beginAuth.mockResolvedValue({ challenge: "c" });
    m.startAuthentication.mockResolvedValue({ id: "cred" });
    m.finishAuth.mockResolvedValue({ ok: true, email: "a@b.c", token_hash: "hash-1" });
    m.verifyOtp.mockResolvedValue({ error: null });
  });

  it("troca o token_hash pela sessão mandando só token_hash e type (o GoTrue recusa o e-mail junto)", async () => {
    const { result } = renderHook(() => usePasskey());
    await expect(result.current.signIn()).resolves.toEqual({ email: "a@b.c" });
    expect(m.verifyOtp).toHaveBeenCalledTimes(1);
    expect(m.verifyOtp.mock.calls[0][0]).toStrictEqual({ token_hash: "hash-1", type: "magiclink" });
  });

  it("erro do GoTrue na troca vira erro do login", async () => {
    m.verifyOtp.mockResolvedValue({ error: new Error("token has expired or is invalid") });
    const { result } = renderHook(() => usePasskey());
    await expect(result.current.signIn()).rejects.toThrow("token has expired or is invalid");
  });

  it("passkey recusada pelo servidor não chega ao GoTrue", async () => {
    m.finishAuth.mockResolvedValue({ ok: false, error: "Passkey desconhecido" });
    const { result } = renderHook(() => usePasskey());
    await expect(result.current.signIn()).rejects.toThrow("Passkey desconhecido");
    expect(m.verifyOtp).not.toHaveBeenCalled();
  });
});
