import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { funcao, permissoes } from "../support/schema-brizu";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

describe("security boundaries", () => {
  beforeEach(() => {
    process.env["GOOGLE_CLIENT_SECRET"] = "test-google-client-secret-with-enough-entropy";
  });

  afterEach(() => {
    delete process.env["GOOGLE_CLIENT_SECRET"];
    vi.restoreAllMocks();
  });

  it("binds Google OAuth state to the browser nonce", async () => {
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    const state = gcal.signOAuthState("pro", "11111111-1111-4111-8111-111111111111");
    const nonce = state.split(".")[3];

    expect(gcal.verifyOAuthStateCookie(state, nonce)).toMatchObject({
      ok: true,
      kind: "pro",
      refId: "11111111-1111-4111-8111-111111111111",
    });
    expect(gcal.verifyOAuthStateCookie(state, "0".repeat(48))).toEqual({ ok: false });
    expect(gcal.verifyOAuthStateCookie(state, undefined)).toEqual({ ok: false });
  });

  it("rejects unsigned and oversized Stripe webhook bodies before parsing", async () => {
    const { STRIPE_WEBHOOK_MAX_BYTES, verifyWebhook } = await import("@/lib/stripe.server");
    await expect(verifyWebhook(new Request("https://example.test"), "sandbox")).rejects.toThrow(
      "Missing signature",
    );

    const oversized = new Request("https://example.test", {
      method: "POST",
      headers: {
        "stripe-signature": "t=1,v1=00",
        "content-length": String(STRIPE_WEBHOOK_MAX_BYTES + 1),
      },
      body: "{}",
    });
    await expect(verifyWebhook(oversized, "sandbox")).rejects.toThrow("Webhook body too large");
  });

  it("prevents HTML responses from being framed", async () => {
    const { withHtmlSecurityHeaders } = await import("@/server");
    const response = withHtmlSecurityHeaders(
      new Response("<html></html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("CSP libera o Supabase configurado e não fixa o projeto de nuvem antigo", async () => {
    const { withHtmlSecurityHeaders, supabaseOrigem } = await import("@/server");
    const csp =
      withHtmlSecurityHeaders(
        new Response("<html></html>", { headers: { "content-type": "text/html" } }),
      ).headers.get("content-security-policy") ?? "";
    expect(csp).not.toContain("ldenvqayxdgxkiawcgqu");
    const origem = supabaseOrigem();
    if (origem) {
      expect(csp).toMatch(new RegExp(`connect-src [^;]*${origem.replace(/[.:/]/g, "\\$&")}`));
      expect(csp).toMatch(new RegExp(`img-src [^;]*${origem.replace(/[.:/]/g, "\\$&")}`));
      // realtime (ws:// ou wss://) precisa estar listado à parte
      const ws = origem.replace(/^http/, "ws");
      expect(csp).toMatch(new RegExp(`connect-src [^;]*${ws.replace(/[.:/]/g, "\\$&")}`));
    }
    // sem Supabase em http, o navegador ainda força https nas demais chamadas
    if (!origem?.startsWith("http://")) expect(csp).toContain("upgrade-insecure-requests");
  });

  it("limits detailed plan state to members of the requested shop", () => {
    // Antes: texto da migração legada 20261008233500_plan_state_membership_privacy.
    // Agora: corpo final de dz23_plan_state e permissões finais de get_effective_plan.
    const planState = funcao("public.dz23_plan_state");
    expect(planState).toContain("member.user_id = auth.uid()");
    expect(planState).toContain("owner_shop.owner_id = auth.uid()");
    expect(permissoes("FUNCTION public.get_effective_plan(_shop_id uuid)")).toEqual([
      "REVOKE ALL ON FUNCTION public.get_effective_plan(_shop_id uuid) FROM PUBLIC;",
      "GRANT ALL ON FUNCTION public.get_effective_plan(_shop_id uuid) TO service_role;",
    ]);
  });
});
