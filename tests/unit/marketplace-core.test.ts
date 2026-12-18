import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  VERTICALS,
  belongsToVertical,
  citySlug,
  normalizeTerm,
  prettyFromSlug,
  segmentForCategory,
} from "@/lib/marketplace/verticals";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { shopListJsonLd, shopProfileJsonLd } from "@/lib/marketplace/jsonld";
import type {
  MarketplaceShop,
  MarketplaceShopProfile,
} from "@/lib/marketplace/marketplace.functions";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

function shop(over: Partial<MarketplaceShop> = {}): MarketplaceShop {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "barbearia-x",
    name: "Barbearia X",
    logo_url: null,
    cover_url: null,
    address: null,
    city: "São Paulo",
    state: "SP",
    latitude: null,
    longitude: null,
    business_type: "barbearia",
    primary_color: null,
    premium: false,
    avg_rating: 0,
    reviews_count: 0,
    segments: [],
    ...over,
  };
}

describe("Núcleo de marketplace", () => {
  it("VERTICAL_SEGMENTATION — cada produto opera só os seus tipos de negócio", () => {
    expect([...VERTICALS.barber.businessTypes]).toEqual(["barbearia"]);
    expect([...VERTICALS.beauty.businessTypes]).toEqual(["salao", "estetica"]);

    expect(belongsToVertical(VERTICALS.beauty, "barbearia")).toBe(false);
    expect(belongsToVertical(VERTICALS.barber, "salao")).toBe(false);
    expect(belongsToVertical(VERTICALS.beauty, "salao")).toBe(true);
    expect(belongsToVertical(VERTICALS.beauty, null)).toBe(false);
  });

  it("CURRENT_VERTICAL — este repositório é o Brizu (todos os ramos)", () => {
    expect(CURRENT_VERTICAL.id).toBe("brizu");
    // motor de regras herdado do Barber: toda empresa do Brizu é gravada assim
    expect([...CURRENT_VERTICAL.businessTypes]).toEqual(["barbearia"]);
    expect(segmentForCategory(CURRENT_VERTICAL, "Aula de pilates")).toBe("academia");
    expect(segmentForCategory(CURRENT_VERTICAL, "Barba com navalha")).toBe("cabelo");
    expect(segmentForCategory(CURRENT_VERTICAL, "Design de sobrancelha")).toBe("sobrancelhas");
  });

  it("SERVER_DECIDES_VERTICAL — a vertical nunca vem do cliente", () => {
    // Se `business_type` entrasse pelo payload, uma requisição forjada no deploy
    // do Beleza devolveria barbearias.
    const src = read("src/lib/marketplace/marketplace.functions.ts");
    expect(src).toMatch(/const vertical = CURRENT_VERTICAL;/);
    expect(src).toMatch(/\.in\("business_type", \[\.\.\.vertical\.businessTypes\]\)/);
    // Nenhum campo de entrada aceita tipo de negócio ou vertical.
    const inputs = src.match(/\.validator\([\s\S]*?\)\n/g) ?? [];
    expect(inputs.length).toBeGreaterThan(0);
    for (const block of inputs) {
      expect(block).not.toMatch(/business_type|businessType|vertical/);
    }
  });

  it("CITY_SLUG — grafias diferentes da mesma cidade caem no mesmo slug", () => {
    expect(citySlug("São Paulo")).toBe("sao-paulo");
    expect(citySlug("sao paulo")).toBe("sao-paulo");
    expect(citySlug("SAO  PAULO")).toBe("sao-paulo");
    expect(citySlug("Santa Bárbara d'Oeste")).toBe("santa-barbara-d-oeste");
    expect(citySlug(null)).toBe("");
    expect(prettyFromSlug("sao-paulo")).toBe("Sao Paulo");
  });

  it("NORMALIZE — acento e caixa não atrapalham a busca", () => {
    expect(normalizeTerm("Cílios & Sobrancelhas")).toBe("cilios sobrancelhas");
    expect(normalizeTerm(undefined)).toBe("");
  });

  it("SEGMENTS — categoria livre do lojista cai no segmento certo", () => {
    const beauty = VERTICALS.beauty;
    expect(segmentForCategory(beauty, "Extensão de Cílios")).toBe("cilios");
    expect(segmentForCategory(VERTICALS.barber, "Barba com navalha")).toBe("barba");
    expect(segmentForCategory(VERTICALS.barber, "Corte degradê")).toBe("corte");
    expect(segmentForCategory(beauty, "MANICURE")).toBe("unhas");
    expect(segmentForCategory(beauty, "Design de sobrancelha com henna")).toBe("sobrancelhas");
    expect(segmentForCategory(beauty, "Limpeza de Pele")).toBe("estetica");
    // Categoria que não casa não é forçada para lugar nenhum.
    expect(segmentForCategory(beauty, "Combo especial")).toBeNull();
    expect(segmentForCategory(beauty, null)).toBeNull();
  });

  it("JSONLD_ITEMLIST — lista de estabelecimentos com URL absoluta", () => {
    const data = shopListJsonLd({
      name: "Barbearias em São Paulo",
      origin: "https://brizu.com.br",
      shops: [shop(), shop({ id: "b", slug: "outro", name: "Outro" })],
    });
    expect(data["@type"]).toBe("ItemList");
    expect(data["numberOfItems"]).toBe(2);
    const items = data["itemListElement"] as Array<Record<string, unknown>>;
    expect(items[0]?.["url"]).toBe("https://brizu.com.br/barbearia-x");
  });

  it("JSONLD_NO_FAKE_RATING — nota só é declarada quando existe avaliação", () => {
    const base: MarketplaceShopProfile = {
      ...shop(),
      phone: null,
      instagram_url: null,
      website_url: null,
      business_hours: null,
      services: [],
      professionals: [],
    };
    const semAvaliacao = shopProfileJsonLd({ shop: base, origin: "https://x.com" });
    expect(semAvaliacao["@type"]).toBe("BarberShop");
    expect(semAvaliacao["aggregateRating"]).toBeUndefined();

    const comAvaliacao = shopProfileJsonLd({
      shop: { ...base, avg_rating: 4.5, reviews_count: 12 },
      origin: "https://x.com",
    });
    const rating = comAvaliacao["aggregateRating"] as Record<string, unknown>;
    expect(rating["ratingValue"]).toBe(4.5);
    expect(rating["reviewCount"]).toBe(12);
    expect(rating["bestRating"]).toBe(5);
  });

  it("SHARED_CORE — a faixa de público usa os rótulos da vertical, sem if de produto", () => {
    const src = read("src/components/public/audience-switch.tsx");
    expect(src).toMatch(/vertical\.businessAudienceLabel/);
    expect(src).toMatch(/vertical\.clientAudienceLabel/);
    // Sem os comentários: o texto do rótulo não pode estar escrito no componente.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/Barbearia|Salão/);
    // E precisa aparecer no celular: era `hidden md:block` no Barber.
    expect(code).not.toMatch(/hidden md:block/);
  });

  it("NO_PRIVATE_DATA — o marketplace só lê views públicas", () => {
    const src = read("src/lib/marketplace/marketplace.functions.ts");
    const tables = Array.from(src.matchAll(/\.from\("([a-z_]+)"\)/g)).map((m) => m[1]);
    expect(new Set(tables)).toEqual(
      new Set([
        "marketplace_shops",
        "marketplace_shop_stats",
        "public_services",
        "public_professionals",
      ]),
    );
  });
});
