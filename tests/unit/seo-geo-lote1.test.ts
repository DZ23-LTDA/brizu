import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { seoMeta } from "@/lib/conteudo/seo";
import {
  ofertasDosPlanos,
  organizationJsonLd,
  PUBLIC_BRANDS,
  softwareApplicationJsonLd,
} from "@/lib/conteudo/discoverability";
import { FAQ, FAQ_HOME } from "@/lib/conteudo/faq-publico";
import { PLAN_TIERS, STRIPE_CATALOG } from "@/data/stripe-catalog";
import { MARCA } from "@/lib/infra/marca";
import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";

const ler = (f: string) => readFileSync(f, "utf8");
const reais = (c: number) =>
  (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/\s/g, " ");

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("metadados (seoMeta)", () => {
  it("imagem com caminho relativo vira URL absoluta (og:image e twitter:image)", () => {
    const { meta } = seoMeta({ title: "T", description: "D", path: "/planos", image: "/x.webp" });
    const og = meta.find((m) => m.property === "og:image")?.content;
    const tw = meta.find((m) => m.name === "twitter:image")?.content;
    expect(og).toBe("https://brizu.com.br/x.webp");
    expect(tw).toBe(og);
  });

  it("páginas de ajuda, legais e blog usam seoMeta (canonical, og e twitter completos)", () => {
    for (const f of ["ajuda", "lgpd", "termos", "politica", "blog.index"]) {
      expect(ler(`src/routes/${f}.tsx`)).toContain("seoMeta({");
    }
  });

  it("o fluxo /agendar aponta a página da empresa como canônica (sem noindex)", () => {
    const fonte = ler("src/routes/agendar.$shopSlug.tsx");
    expect(fonte).not.toMatch(/noindex: true/);
    expect(fonte).toContain("canonicalPath: `/${params.shopSlug}`");
    const head = seoMeta({
      title: "Agendar",
      description: "D",
      path: "/agendar/loja-x",
      canonicalPath: "/loja-x",
    });
    expect(head.links).toEqual([{ rel: "canonical", href: "https://brizu.com.br/loja-x" }]);
    // a prévia compartilhada continua levando ao fluxo de agendamento
    expect(head.meta.find((m) => m.property === "og:url")?.content).toBe(
      "https://brizu.com.br/agendar/loja-x",
    );
  });
});

describe("dados estruturados", () => {
  it("SoftwareApplication traz os preços mensais da fonte única", () => {
    const app = softwareApplicationJsonLd(PUBLIC_BRANDS.barber) as {
      offers: { lowPrice: string; highPrice: string; offers: { price: string }[] };
    };
    // uma unidade só: o preço mensal de cada plano (a faixa anunciada em /planos)
    const precos = PLAN_TIERS.map((t) =>
      (STRIPE_CATALOG[t].prices.monthly.amountCents / 100).toFixed(2),
    );
    expect(app.offers.offers.map((o) => o.price)).toEqual(precos);
    expect(app.offers.lowPrice).toBe("79.90");
    expect(app.offers.highPrice).toBe("219.90");
    const ofertas = ofertasDosPlanos(MARCA.origem);
    expect(ofertas[0]).toMatchObject({ priceCurrency: "BRL" });
    // contratação depende do checkout: nada de "disponível" no markup
    expect(JSON.stringify(ofertas)).not.toContain("availability");
  });

  it("a outra marca (DZ23 Beleza) nunca recebe preços, contato ou sede do Brizu", () => {
    const app = JSON.stringify(softwareApplicationJsonLd(PUBLIC_BRANDS.beauty));
    const org = JSON.stringify(organizationJsonLd(PUBLIC_BRANDS.beauty));
    expect(app).not.toContain("offers");
    expect(app).not.toContain("Brizu");
    for (const texto of [MARCA.whatsappSuporte, MARCA.emailContato, "Águas Lindas"]) {
      expect(org).not.toContain(texto);
    }
  });

  it("Organization tem contato e só cidade/UF (sem endereço da sede)", () => {
    const org = organizationJsonLd(PUBLIC_BRANDS.barber) as Record<string, unknown>;
    expect(org["@id"]).toBe("https://brizu.com.br/#organization");
    expect(JSON.stringify(org.contactPoint)).toContain(`+${MARCA.whatsappSuporte}`);
    expect(JSON.stringify(org.address)).not.toMatch(/Quadra|Lote|72925/);
  });

  it("a home publica FAQPage com o MESMO texto da seção visível", () => {
    const home = ler("src/routes/index.tsx");
    expect(home).toContain("const PERGUNTAS = FAQ_HOME;");
    expect(home).toContain('"@type": "FAQPage"');
    expect(home).toContain("mainEntity: FAQ_HOME.map");
    expect(FAQ_HOME.length).toBeGreaterThanOrEqual(5);
  });

  it("/planos publica preços e trilha de navegação", () => {
    const planos = ler("src/routes/planos.tsx");
    expect(planos).toContain("softwareApplicationJsonLd(PUBLIC_BRANDS.barber)");
    expect(planos).toContain('"@type": "BreadcrumbList"');
  });
});

describe("perguntas frequentes", () => {
  it("responde às dúvidas mais buscadas, sem repetir pergunta", () => {
    const perguntas = FAQ.map((f) => f.q);
    expect(new Set(perguntas).size).toBe(perguntas.length);
    for (const busca of [
      "Quanto custa um sistema de agendamento para salão de beleza?",
      "Como agendar horário em salão de beleza pela internet?",
      "Como diminuir as faltas dos clientes (no-show) no salão?",
    ]) {
      expect(perguntas).toContain(busca);
    }
  });

  it("o preço citado no FAQ é o do catálogo", () => {
    const resposta = FAQ.find((f) => f.q.startsWith("Quanto custa um sistema"))!.a.replace(
      /\s/g,
      " ",
    );
    expect(resposta).toContain(reais(STRIPE_CATALOG.starter.prices.monthly.amountCents));
    expect(resposta).toContain(reais(STRIPE_CATALOG.enterprise.prices.monthly.amountCents));
  });
});

describe("llms.txt e IndexNow", () => {
  it("agendamento online aparece como condicional (só quando a empresa ativa)", () => {
    const llms = ler("public/llms.txt");
    expect(llms).toContain("nas empresas que ativaram a agenda");
    const pergunta = FAQ.find((f) => f.q.startsWith("Como agendar horário em salão"))!;
    expect(pergunta.a).toContain("Nos que oferecem agendamento online");
  });

  it("llms.txt tem os preços mensais do catálogo e não aponta para redirecionamentos", () => {
    const llms = ler("public/llms.txt").replace(/\s/g, " ");
    for (const t of PLAN_TIERS) {
      expect(llms).toContain(reais(STRIPE_CATALOG[t].prices.monthly.amountCents));
    }
    // o período de teste citado é o oficial
    expect(llms).toContain(`${TRIAL_LABEL} grátis`);
    expect(llms).not.toMatch(/brizu\.com\.br\/(saloes|esteticas)\b/);
    for (const secao of ["## O que é", "## Para quem é", "## Como funciona"]) {
      expect(llms).toContain(secao);
    }
  });

  it("/.well-known/indexnow.txt só publica uma chave no formato do protocolo", async () => {
    const { Route } = await import("@/routes/[.]well-known/indexnow[.]txt");
    const get = (Route.options.server as unknown as { handlers: { GET: () => Promise<Response> } })
      .handlers.GET;
    vi.stubEnv("INDEXNOW_KEY", "");
    expect((await get()).status).toBe(404);
    vi.stubEnv("INDEXNOW_KEY", "chave com espaço");
    expect((await get()).status).toBe(404);
    vi.stubEnv("INDEXNOW_KEY", "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d");
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d");
  });
});
