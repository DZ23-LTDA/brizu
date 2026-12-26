import { describe, expect, it, vi } from "vitest";
import { enderecoDePushAceito } from "@/lib/infra/push-endereco";

const validadores = vi.hoisted(() => [] as Array<(d: unknown) => unknown>);
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const cadeia = {
      middleware: () => cadeia,
      validator: (v: (d: unknown) => unknown) => {
        validadores.push(v);
        return cadeia;
      },
      handler: () => cadeia,
    };
    return cadeia;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

describe("endereço de push", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-by3p.notify.windows.com/w/?token=abc",
  ])("aceita %s", (e) => expect(enderecoDePushAceito(e)).toBe(true));

  it.each([
    "https://atacante.example/push",
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/abc",
    "https://fcm.googleapis.com@10.0.0.5/abc",
    "https://fcm.googleapis.com.atacante.example/abc",
    "https://push.apple.com.atacante.example/abc",
    "https://atacantepush.apple.com/abc",
    "https://127.0.0.1/abc",
    "https://[::1]/abc",
    "não é endereço",
  ])("recusa %s", (e) => expect(enderecoDePushAceito(e)).toBe(false));

  it("o cadastro do aparelho recusa host fora da lista", async () => {
    await import("@/lib/infra/push.functions");
    const inscrever = validadores[0]!;
    const inscricao = { p256dh: "a", auth: "b" };
    expect(() => inscrever({ ...inscricao, endpoint: "https://atacante.example/x" })).toThrow();
    expect(() =>
      inscrever({ ...inscricao, endpoint: "https://fcm.googleapis.com/fcm/send/x" }),
    ).not.toThrow();
  });
});
