import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  articleJsonLd,
  organizationJsonLd,
  PUBLIC_BRANDS,
  resolvePublicBrand,
  softwareApplicationJsonLd,
} from "@/lib/conteudo/discoverability";
import { PRIVATE_ROBOTS_DIRECTIVE, privatePageMeta, seoMeta } from "@/lib/conteudo/seo";

describe("public discoverability", () => {
  it("resolves each official domain to its own brand", () => {
    expect(resolvePublicBrand("https://brizu.com.br", "beauty").key).toBe("barber");
    expect(resolvePublicBrand("https://dz23beleza.com.br", "barber").key).toBe("beauty");
  });

  it("builds factual SoftwareApplication markup with the catalog pricing (never invented)", () => {
    const schema = softwareApplicationJsonLd(PUBLIC_BRANDS.barber);
    expect(schema).toMatchObject({
      "@type": "SoftwareApplication",
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      url: "https://brizu.com.br",
    });
    expect(schema.featureList).toContain("Split de pagamentos");
    // preços só da fonte única (src/data/stripe-catalog.ts), os mesmos de /planos
    expect(schema.offers).toMatchObject({
      "@type": "AggregateOffer",
      priceCurrency: "BRL",
      lowPrice: "79.90",
      highPrice: "219.90",
      offerCount: 4,
    });
  });

  it("identifies the publisher as an Organization with a stable id and logo", () => {
    expect(organizationJsonLd(PUBLIC_BRANDS.barber)).toMatchObject({
      "@type": "Organization",
      "@id": "https://brizu.com.br/#organization",
      name: "Brizu",
      logo: {
        "@type": "ImageObject",
        url: "https://brizu.com.br/brand/icon-512.png",
      },
    });
  });

  it("emits canonical, social cards and an explicit public indexing directive", () => {
    const head = seoMeta({
      title: "Barbearias em São Paulo",
      description: "Encontre uma barbearia.",
      path: "/buscar/sp/sao-paulo",
    });
    expect(head.links).toContainEqual({
      rel: "canonical",
      href: "https://brizu.com.br/buscar/sp/sao-paulo",
    });
    expect(head.meta).toContainEqual({
      property: "og:url",
      content: "https://brizu.com.br/buscar/sp/sao-paulo",
    });
    expect(head.meta).toContainEqual({ name: "twitter:card", content: "summary_large_image" });
    expect(head.meta).toContainEqual({
      name: "robots",
      content: "index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1",
    });
  });

  it("keeps authenticated and token-bearing pages out of every index", () => {
    const head = privatePageMeta("Painel");
    expect(head).not.toHaveProperty("links");
    expect(head.meta).toContainEqual({ name: "robots", content: PRIVATE_ROBOTS_DIRECTIVE });
    expect(head.meta).toContainEqual({ name: "googlebot", content: PRIVATE_ROBOTS_DIRECTIVE });

    const authenticatedLayout = readFileSync("src/routes/_authenticated.tsx", "utf8");
    expect(authenticatedLayout).toContain("privatePageMeta");
  });

  it("builds variable-driven BlogPosting markup", () => {
    const schema = articleJsonLd({
      brand: PUBLIC_BRANDS.beauty,
      headline: "Agenda sem conflitos",
      description: "Como organizar horários.",
      url: "https://dz23beleza.com.br/blog/agenda-sem-conflitos",
      datePublished: "2026-08-25T10:00:00Z",
      dateModified: "2026-08-26T10:00:00Z",
      authorName: "Equipe DZ23",
    });
    expect(schema).toMatchObject({
      "@type": "BlogPosting",
      headline: "Agenda sem conflitos",
      mainEntityOfPage: "https://dz23beleza.com.br/blog/agenda-sem-conflitos",
    });
  });

  it("keeps private surfaces out of robots and documents LLM limits", () => {
    const robots = readFileSync("public/robots.txt", "utf8");
    const llms = readFileSync("public/llms.txt", "utf8");
    expect(robots).toContain("Disallow: /api");
    expect(robots).toContain("Disallow: /admin");
    expect(robots).toContain("Disallow: /professional");
    expect(robots).toContain("Disallow: /reset-password");
    expect(robots).toContain("Disallow: /reivindicar/");
    expect(robots).toContain("Sitemap: https://brizu.com.br/sitemap.xml");
    expect(llms).toContain("Split de pagamentos");
    expect(llms).toContain("Não presuma");
  });

  it("GA4_ENABLED=NO — nenhum measurement id embutido, de nenhuma das marcas", () => {
    // Decisão do proprietário: GA4 desligado. Este teste trava a decisão — antes
    // ele EXIGIA o measurement id e passou a contradizê-la.
    const root = readFileSync("src/routes/__root.tsx", "utf8");
    expect(root).not.toContain("G-28YHGGVFJJ");
    expect(root).not.toContain("G-16RFK9CZFN"); // id do Beleza, nunca no Barber
    expect(root).not.toContain('<script async src="https://www.googletagmanager.com');
    expect(root).not.toMatch(/gtag\('config'/);
  });

  /*
   * O login do Barber servia tambem `adm.dz23.com.br`, com o <title> trocado
   * por um `createIsomorphicFn` que lia o Host da requisicao. O `adm` virou
   * aplicacao propria (dz23-ia PR #114), e este app nao serve mais outro
   * dominio -- o ramo condicional saiu. Este caso impede a volta.
   *
   * A checagem e sobre `tituloDoLogin` e o IMPORT, nao sobre o arquivo todo:
   * `useEhControlPlane` fica (ele toca a UI do painel de plataforma) e
   * `createIsomorphicFn` aparece no comentario que explica a remocao.
   */
  it("keeps the login title fixed to the Brizu brand, never the platform control plane", () => {
    const login = readFileSync("src/routes/login.tsx", "utf8");

    // O titulo e um objeto constante, nao um ramo que depende de Host.
    const titulo = /const tituloDoLogin = \{[\s\S]*?\};/u.exec(login);
    expect(titulo).not.toBeNull();
    expect(titulo![0]).toContain("Brizu");
    expect(titulo![0]).not.toMatch(/control plane/iu);
    expect(titulo![0]).not.toMatch(/adm\./u);

    // O mecanismo que permitia decidir por Host nao pode voltar ao import.
    expect(login).not.toMatch(/import\s*\{[^}]*\bcreateIsomorphicFn\b/u);

    // E o `head` nao pode voltar a ler Host: o titulo agora e estatico.
    const head = /head:\s*async\s*\(\)\s*=>\s*\{[\s\S]*?\n {2}\}/u.exec(login);
    expect(head).not.toBeNull();
    expect(head![0]).not.toMatch(/getRequest|headers\.get\(["']host/iu);
  });
});
