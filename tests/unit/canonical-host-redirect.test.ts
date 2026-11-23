import { describe, expect, it } from "vitest";

import { isCanonicalHost } from "@/lib/canonical-host";
import { withCanonicalHostRedirect } from "@/server";

describe("canonical host redirect", () => {
  it("permanently redirects the apex while preserving path and query", () => {
    const response = withCanonicalHostRedirect(
      new Request("https://dz23barber.com.br/blog/artigo?q=barba%20premium&pagina=2"),
    );

    expect(response?.status).toBe(308);
    expect(response?.headers.get("location")).toBe(
      "https://www.dz23barber.com.br/blog/artigo?q=barba%20premium&pagina=2",
    );
    expect(response?.headers.get("cache-control")).toContain("max-age=86400");
  });

  it("uses the original host forwarded by the production proxy", () => {
    const response = withCanonicalHostRedirect(
      new Request("http://barber:3000/planos?ciclo=anual", {
        headers: { "x-forwarded-host": "dz23barber.com.br:443" },
      }),
    );

    expect(response?.status).toBe(308);
    expect(response?.headers.get("location")).toBe(
      "https://www.dz23barber.com.br/planos?ciclo=anual",
    );
  });

  it("does not loop when Traefik forwards the canonical www host", () => {
    const response = withCanonicalHostRedirect(
      new Request("http://barber:3000/planos?ciclo=anual", {
        headers: { "x-forwarded-host": "www.dz23barber.com.br" },
      }),
    );

    expect(response).toBeNull();
  });

  it("treats only www as indexable when a proxy bypasses the server redirect", () => {
    expect(isCanonicalHost("www.dz23barber.com.br")).toBe(true);
    expect(isCanonicalHost("dz23barber.com.br")).toBe(false);
  });

  it.each([
    "https://www.dz23barber.com.br/planos",
    "http://127.0.0.1:3000/planos",
    "https://dz23barber.com.br.evil.example/planos",
  ])("does not redirect an unrelated or already canonical origin: %s", (url) => {
    expect(withCanonicalHostRedirect(new Request(url))).toBeNull();
  });
});
