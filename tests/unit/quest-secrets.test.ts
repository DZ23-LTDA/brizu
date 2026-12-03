/**
 * Quest §29 — Security tests: primitivas de segredos server-side.
 * Cobre: comparação timing-safe, metadata de credencial (nunca vaza o
 * segredo completo), convite CSPRNG single-use e envelope AES-256-GCM.
 */
import { createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";

const MASTER_KEY_HEX = "a".repeat(64);

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    marker: "admin-client",
    rpc: vi.fn(async function (this: { marker?: string }) {
      if (this?.marker !== "admin-client") {
        throw new Error("rpc_client_context_lost");
      }
      return { data: MASTER_KEY_HEX, error: null };
    }),
  },
}));

import {
  clearVaultCache,
  credentialMetadata,
  decryptSecret,
  encryptSecret,
  generateInviteToken,
  hashInviteToken,
  timingSafeEqualStr,
} from "../../src/lib/quest/secrets.server";

describe("timingSafeEqualStr", () => {
  it("aceita strings idênticas", () => {
    expect(timingSafeEqualStr("abc123", "abc123")).toBe(true);
  });
  it("rejeita strings diferentes", () => {
    expect(timingSafeEqualStr("abc123", "abc124")).toBe(false);
  });
  it("rejeita tamanhos diferentes sem lançar", () => {
    expect(timingSafeEqualStr("short", "muchlonger")).toBe(false);
  });
});

describe("credentialMetadata (BYOC: nunca expõe o secret completo)", () => {
  it("sem credencial → configured=false, last4=null", () => {
    expect(credentialMetadata(null, "2026-01-01")).toEqual({
      configured: false,
      last4: null,
      updatedAt: null,
    });
  });
  it("expõe apenas last4 (nunca o valor completo)", () => {
    const meta = credentialMetadata("EAAB1234567890XYZW", "2026-01-01T00:00:00Z");
    expect(meta.configured).toBe(true);
    expect(meta.last4).toBe("XYZW");
    expect(JSON.stringify(meta)).not.toContain("EAAB1234567890");
  });
  it("segredo curto demais → last4=null", () => {
    expect(credentialMetadata("ab", null).last4).toBeNull();
  });
});

describe("generateInviteToken (§3 convite single-use)", () => {
  it("token CSPRNG com entropia suficiente e hash determinístico", () => {
    const { token, tokenHash } = generateInviteToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(tokenHash).toHaveLength(64); // sha256 hex
    expect(hashInviteToken(token)).toBe(tokenHash);
  });
  it("dois convites nunca colidem (single-use)", () => {
    const a = generateInviteToken();
    const b = generateInviteToken();
    expect(a.token).not.toBe(b.token);
    expect(a.tokenHash).not.toBe(b.tokenHash);
  });
});

describe("envelope AES-256-GCM (tokens/credenciais at rest)", () => {
  beforeEach(() => clearVaultCache());

  it("roundtrip: encrypt → decrypt devolve o original", async () => {
    const plaintext = "refresh-token-super-secreto-123";
    const envelope = await encryptSecret(plaintext);
    expect(envelope.startsWith("enc1:")).toBe(true);
    expect(envelope).not.toContain(plaintext);
    expect(await decryptSecret(envelope)).toBe(plaintext);
  });

  it("envelope adulterado → null (nunca lança o conteúdo)", async () => {
    const envelope = await encryptSecret("payload");
    const parts = envelope.split(":");
    const tampered = [parts[0], parts[1], parts[2], "AAAA" + parts[3].slice(4)].join(":");
    expect(await decryptSecret(tampered)).toBeNull();
  });

  it("valor fora do envelope versionado → null", async () => {
    expect(await decryptSecret("plaintext-sem-envelope")).toBeNull();
    expect(await decryptSecret(null)).toBeNull();
  });

  it("dois envelopes do mesmo plaintext diferem (IV aleatório)", async () => {
    const a = await encryptSecret("mesmo-valor");
    const b = await encryptSecret("mesmo-valor");
    expect(a).not.toBe(b);
  });
});

// Sanidade: sha256 usado nos convites bate com implementação conhecida.
it("hashInviteToken usa SHA-256", () => {
  expect(hashInviteToken("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
});
