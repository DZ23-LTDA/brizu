import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { definicao, funcao, SCHEMA_INICIAL } from "../support/schema-brizu";

// Antes: conferia o texto da migração legada 20260825233000_prereg_activation.
// Agora: confere as mesmas regras no estado final do banco do Brizu (formato pg_dump).
const reivindicacao = funcao("public.redeem_pre_registration_claim");
const convites = definicao("CREATE TABLE public.pre_registration_claim_invites (");
const campanhas = definicao("CREATE TABLE public.activation_campaigns (");
const server = readFileSync("src/lib/plataforma/pre-registration.server.ts", "utf8");
const publicRoute = readFileSync("src/routes/ativar.$token.tsx", "utf8");

describe("pre-registration production security contract", () => {
  it("keeps prospects outside shops until the transactional claim", () => {
    expect(SCHEMA_INICIAL).toContain("CREATE TABLE public.pre_registered_businesses (");
    expect(reivindicacao.indexOf("ownership_verified_at IS NULL")).toBeGreaterThan(0);
    expect(reivindicacao.indexOf("ownership_verified_at IS NULL")).toBeLessThan(
      reivindicacao.indexOf("INSERT INTO public.shops("),
    );
  });

  it("stores only token hashes with expiry, revocation and single-active enforcement", () => {
    expect(convites).toContain("token_hash text NOT NULL,");
    expect(convites).toContain("CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))");
    expect(SCHEMA_INICIAL).toContain(
      "ADD CONSTRAINT pre_registration_claim_invites_token_hash_key UNIQUE (token_hash);",
    );
    expect(convites).toContain("expires_at timestamp with time zone NOT NULL,");
    expect(convites).toContain("'REVOKED'::text");
    expect(SCHEMA_INICIAL).toContain(
      "CREATE UNIQUE INDEX pre_registration_one_active_invite ON public.pre_registration_claim_invites USING btree (pre_registration_id) WHERE (status = 'ACTIVE'::text);",
    );
    expect(SCHEMA_INICIAL).not.toMatch(/activation_token\s+text/i);
    expect(server).toContain("sha256Hex(token)");
  });

  it("requires ownership proof and blocks duplicate claims", () => {
    expect(reivindicacao).toContain("ownership_verification_required");
    expect(reivindicacao).toContain("already_claimed");
    expect(reivindicacao).toContain("FOR UPDATE");
    expect(SCHEMA_INICIAL).toContain(
      "ADD CONSTRAINT pre_registered_businesses_claimed_shop_id_key UNIQUE (claimed_shop_id);",
    );
  });

  it("keeps activation campaigns disabled without an explicit runtime gate", () => {
    expect(campanhas).toContain("send_enabled boolean DEFAULT false NOT NULL,");
    expect(SCHEMA_INICIAL).toContain("activation_campaign_send_disabled");
    expect(SCHEMA_INICIAL).toContain(
      "current_setting('app.activation_campaign_send_enabled', true)",
    );
    expect(server).not.toMatch(/sendEmail|sendWhatsapp|processCampaignBatch/);
  });

  it("prevents indexing and referrer token leakage on the activation page", () => {
    expect(publicRoute).toContain('content: "noindex,nofollow,noarchive"');
    expect(publicRoute).toContain('content: "no-referrer"');
    expect(publicRoute).toContain("Seus dados não serão publicados automaticamente");
  });
});
