import { describe, expect, it } from "vitest";

import { withPublicCacheHeaders } from "@/server";

describe("public performance headers", () => {
  it("caches fingerprinted build assets immutably", () => {
    const response = withPublicCacheHeaders(
      new Request("https://www.dz23barber.com.br/assets/app-abc123.js"),
      new Response("asset"),
    );

    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("caches public media without making HTML persistent", () => {
    const media = withPublicCacheHeaders(
      new Request("https://www.dz23barber.com.br/marketing/hero.webp"),
      new Response("image"),
    );
    const html = withPublicCacheHeaders(
      new Request("https://www.dz23barber.com.br/"),
      new Response("html"),
    );

    expect(media.headers.get("cache-control")).toContain("max-age=2592000");
    expect(html.headers.has("cache-control")).toBe(false);
  });
});
