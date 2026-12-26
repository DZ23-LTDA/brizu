import { describe, expect, it } from "vitest";

import { isCanonicalHost } from "@/lib/infra/canonical-host";
import { withCanonicalHostRedirect, withNonCanonicalNoindex } from "@/server";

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

describe("noindex fora do host canônico (decidido no servidor)", () => {
  const html = () =>
    new Response("<!doctype html><title>x</title>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });

  it.each([
    ["localhost do CI", "http://127.0.0.1:3100/planos", {}],
    ["preview", "https://brizu-preview.example.app/", {}],
    [
      "proxy que pulou o redirect do www",
      "http://barber:3000/",
      { "x-forwarded-host": "www.brizu.com.br" },
    ],
    ["host interno sem o host repassado", "http://barber:3000/", {}],
    [
      "preview com X-Forwarded-Host forjado",
      "https://brizu-preview.example.app/",
      { "x-forwarded-host": "brizu.com.br" },
    ],
    [
      "IP público com X-Forwarded-Host forjado",
      "http://203.0.113.7/",
      { "x-forwarded-host": "brizu.com.br" },
    ],
    ["IP privado sem o host repassado", "http://10.0.1.5:3000/", {}],
    [
      "IPv6 público com X-Forwarded-Host forjado",
      "http://[2001:db8::1]:3000/",
      { "x-forwarded-host": "brizu.com.br" },
    ],
    ["IPv6 de loopback sem o host repassado", "http://[::1]:3000/", {}],
    ["X-Forwarded-Host que não é um host", "http://barber:3000/", { "x-forwarded-host": "a b/c" }],
    ["X-Forwarded-Host vazio", "http://barber:3000/", { "x-forwarded-host": "" }],
    [
      "X-Forwarded-Host com caminho",
      "http://barber:3000/",
      { "x-forwarded-host": "brizu.com.br/preview" },
    ],
    [
      "lista com o canônico e o host real do preview",
      "http://barber:3000/",
      { "x-forwarded-host": "brizu.com.br, brizu-preview.example.app" },
    ],
  ])("põe X-Robots-Tag noindex no HTML: %s", (_rotulo, url, headers) => {
    const r = withNonCanonicalNoindex(new Request(url, { headers }), html());
    expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(r.status).toBe(200);
  });

  it.each([
    ["host canônico direto", "https://brizu.com.br/planos", {}],
    [
      "contêiner em IPv6 único local atrás do proxy",
      "http://[fd12:3456::7]:3000/",
      { "x-forwarded-host": "brizu.com.br:443" },
    ],
    [
      "contêiner em IP privado atrás do proxy",
      "http://10.0.1.5:3000/",
      { "x-forwarded-host": "brizu.com.br" },
    ],
    [
      "host canônico repassado pelo proxy",
      "http://barber:3000/planos",
      { "x-forwarded-host": "brizu.com.br" },
    ],
  ])("não mexe no HTML do host canônico: %s", (_rotulo, url, headers) => {
    const r = withNonCanonicalNoindex(new Request(url, { headers }), html());
    expect(r.headers.has("x-robots-tag")).toBe(false);
  });

  it("não mexe no que não é HTML nem troca o X-Robots-Tag que a rota pôs", () => {
    const pedido = new Request("http://127.0.0.1:3100/x");
    const json = new Response("{}", { headers: { "content-type": "application/json" } });
    expect(withNonCanonicalNoindex(pedido, json).headers.has("x-robots-tag")).toBe(false);
    const proprio = new Response("<p>x</p>", {
      headers: { "content-type": "text/html", "x-robots-tag": "noindex, nofollow, noarchive" },
    });
    expect(withNonCanonicalNoindex(pedido, proprio).headers.get("x-robots-tag")).toBe(
      "noindex, nofollow, noarchive",
    );
  });
});
