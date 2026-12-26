import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";

const migration = readFileSync(
  "supabase/migrations/20261124000210_brizu_limites_de_fotos.sql",
  "utf8",
);
const serverSigners = [
  "src/lib/loja/barber-catalog.server.ts",
  "src/lib/loja/shop-asset-url.server.ts",
  "src/lib/sofia/sofia-content.server.ts",
].map((path) => [path, readFileSync(path, "utf8")] as const);

describe("Barber image bucket contract", () => {
  it("keeps source upload limits and the idempotent Storage migration aligned", () => {
    expect(MEDIA_BUCKET_UPLOAD_LIMIT_BYTES).toEqual({
      "shop-assets": 2 * 1024 * 1024,
      "catalog-media": 3 * 1024 * 1024,
      "before-after": 3 * 1024 * 1024,
      "blog-covers": 3 * 1024 * 1024,
    });
    for (const [bucket, limit] of Object.entries(MEDIA_BUCKET_UPLOAD_LIMIT_BYTES)) {
      expect(migration).toContain(`'${bucket}', ${limit}::bigint`);
    }
  });

  it("fails before mutating a missing bucket and never deletes media or changes policies", () => {
    expect(migration).toContain("required Barber image buckets are missing");
    expect(migration).not.toMatch(/\bDELETE\b|\bDROP POLICY\b|\bCREATE POLICY\b/i);
  });

  it("uses transform-aware signing in every server-side image delivery path", () => {
    for (const [path, source] of serverSigners) {
      expect(source, path).toContain("createOptimizedSignedImageUrl");
      expect(source, path).not.toContain("createSignedUrls(");
    }
  });
});
