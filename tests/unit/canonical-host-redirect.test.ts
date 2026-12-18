import { describe, expect, it } from "vitest";

import { isCanonicalHost } from "@/lib/infra/canonical-host";
import { withCanonicalHostRedirect } from "@/server";

describe("canonical host redirect", () => {
  it("redireciona o www para o endereço principal (sem www), mantendo caminho e busca", () => {
    const response = withCanonicalHostRedirect(
      new Request("https://www.brizu.com.br/blog/artigo?q=barba%20premium&pagina=2"),
    );

    expect(response?.status).toBe(308);
    expect(response?.headers.get("location")).toBe(
      "https://brizu.com.br/blog/artigo?q=barba%20premium&pagina=2",
    );
    expect(response?.headers.get("cache-control")).toContain("max-age=86400");
  });

  it("uses the original host forwarded by the production proxy", () => {
    const response = withCanonicalHostRedirect(
      new Request("http://barber:3000/planos?ciclo=anual", {
        headers: { "x-forwarded-host": "www.brizu.com.br:443" },
      }),
    );

    expect(response?.status).toBe(308);
    expect(response?.headers.get("location")).toBe("https://brizu.com.br/planos?ciclo=anual");
  });

  it("não entra em laço quando o proxy repassa o host principal", () => {
    const response = withCanonicalHostRedirect(
      new Request("http://barber:3000/planos?ciclo=anual", {
        headers: { "x-forwarded-host": "brizu.com.br" },
      }),
    );

    expect(response).toBeNull();
  });

  it("só o endereço sem www é indexável se um proxy pular o redirecionamento", () => {
    expect(isCanonicalHost("brizu.com.br")).toBe(true);
    expect(isCanonicalHost("www.brizu.com.br")).toBe(false);
  });

  it.each([
    "https://brizu.com.br/planos",
    "http://127.0.0.1:3000/planos",
    "https://www.brizu.com.br.evil.example/planos",
  ])("does not redirect an unrelated or already canonical origin: %s", (url) => {
    expect(withCanonicalHostRedirect(new Request(url))).toBeNull();
  });
});
