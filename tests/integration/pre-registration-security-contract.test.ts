import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync("supabase/migrations/20260825233000_prereg_activation.sql", "utf8");
const server = readFileSync("src/lib/pre-registration.server.ts", "utf8");
const publicRoute = readFileSync("src/routes/ativar.$token.tsx", "utf8");

describe("pre-registration production security contract", () => {
  it("keeps prospects outside shops until the transactional claim", () => {
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.pre_registered_businesses");
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim");
    expect(migration.indexOf("ownership_verified_at IS NULL")).toBeLessThan(
      migration.indexOf("INSERT INTO public.shops("),
    );
  });

  it("stores only token hashes with expiry, revocation and single-active enforcement", () => {
    expect(migration).toContain("token_hash text NOT NULL UNIQUE");
    expect(migration).toContain("expires_at timestamptz NOT NULL");
    expect(migration).toContain("WHERE status='ACTIVE'");
    expect(migration).not.toMatch(/activation_token\s+text/i);
    expect(server).toContain("sha256Hex(token)");
  });

  it("requires ownership proof and blocks duplicate claims", () => {
    expect(migration).toContain("ownership_verification_required");
    expect(migration).toContain("already_claimed");
    expect(migration).toContain("FOR UPDATE");
    expect(migration).toContain("claimed_shop_id uuid UNIQUE");
  });

  it("keeps activation campaigns disabled without an explicit runtime gate", () => {
    expect(migration).toContain("send_enabled boolean NOT NULL DEFAULT false");
    expect(migration).toContain("activation_campaign_send_disabled");
    expect(migration).toContain("current_setting('app.activation_campaign_send_enabled', true)");
    expect(server).not.toMatch(/sendEmail|sendWhatsapp|processCampaignBatch/);
  });

  it("prevents indexing and referrer token leakage on the activation page", () => {
    expect(publicRoute).toContain('content: "noindex,nofollow,noarchive"');
    expect(publicRoute).toContain('content: "no-referrer"');
    expect(publicRoute).toContain("Seus dados não serão publicados automaticamente");
  });
});
