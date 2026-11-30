import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  compacto,
  definicao,
  funcao,
  permissoes,
  politicas,
  SCHEMA_INICIAL,
} from "../support/schema-brizu";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

// Antes: conferia o texto das migrações legadas 20260826170000_barber-public-catalog e
// 20260825233000_prereg_activation. Agora: confere as mesmas regras no estado final
// do banco do Brizu (schema inicial, formato pg_dump).
const fonteCatalogo = definicao("CREATE VIEW dz23_public_projection.barber_catalog_profiles WITH");
const busca = funcao("public.search_barber_catalog");
const reivindicacao = funcao("public.redeem_pre_registration_claim");

const profileRoute = readFileSync("src/routes/$slug.tsx", "utf8");
const claimRoute = readFileSync("src/routes/reivindicar.$slug.tsx", "utf8");
const catalogComponent = readFileSync("src/components/catalog/barber-catalog.tsx", "utf8");
const catalogServer = readFileSync("src/lib/barber-catalog.server.ts", "utf8");
const sitemap = readFileSync("src/lib/marketplace/sitemap.ts", "utf8");
const shopCard = readFileSync("src/components/marketplace/shop-card.tsx", "utf8");
const legacyProfileRoute = readFileSync("src/routes/b.$shopSlug.tsx", "utf8");

describe("public pre-registration catalog contract", () => {
  it("PRE_REGISTRATION_VISIBLE_IN_CATALOG=PASS", () => {
    expect(fonteCatalogo).toContain("(p.catalog_visible = true)");
    expect(fonteCatalogo).toContain("(p.catalog_classification = 'READY_FOR_CATALOG'::text)");
    expect(fonteCatalogo).toContain("(p.provenance_status = 'APPROVED'::text)");
  });

  it("UNCLAIMED_BADGE=PASS", () => {
    expect(profileRoute).toContain("Perfil ainda não reivindicado");
    expect(catalogComponent).toContain("Perfil ainda não reivindicado");
  });

  it("UNCLAIMED_BOOKING_DISABLED=PASS", () => {
    expect(profileRoute).toContain("profile.booking_enabled && profile.shop_id");
    expect(catalogComponent).toContain("profile.booking_enabled");
    expect(fonteCatalogo).toContain("(s.bookings_enabled = true)");
  });

  it("CLAIM_CTA=PASS", () => {
    // texto genérico: a página serve a qualquer ramo, não só barbearia
    expect(profileRoute).toContain("Este negócio é seu? Reivindicar perfil");
    expect(profileRoute).not.toContain("Esta barbearia é sua");
    expect(claimRoute).toContain("requestBarberProfileClaim");
  });

  it("CLAIM_PRESERVES_SLUG=PASS", () => {
    expect(reivindicacao).toContain("_user_id,v_pre.name,v_pre.slug");
    expect(reivindicacao).toContain("'slug_conflict'");
    expect(SCHEMA_INICIAL).not.toContain("left(v_slug,51)");
    expect(shopCard).toContain('to="/$slug"');
    expect(legacyProfileRoute).toContain("REDIRECIONAMENTOS_LEGADOS.perfilCurto(");
    const antigo = REDIRECIONAMENTOS_LEGADOS.perfilCurto("loja") as unknown as {
      options: { to?: string };
    };
    expect(antigo.options.to).toBe("/$slug");
  });

  it("CLAIM_DOES_NOT_DUPLICATE_PROFILE=PASS", () => {
    expect(SCHEMA_INICIAL).toContain(
      "ADD CONSTRAINT pre_registered_businesses_claimed_shop_id_key UNIQUE (claimed_shop_id);",
    );
    // loja reivindicada não aparece duas vezes (perfil pré-cadastrado + loja real)
    expect(compacto(fonteCatalogo)).toContain(
      "(NOT (EXISTS ( SELECT 1 FROM public.pre_registered_businesses p WHERE (p.claimed_shop_id = s.id))))",
    );
    expect(funcao("public.reserve_pre_registration_slug")).toContain("pg_advisory_xact_lock");
  });

  it("CLAIM_PROMOTES_TO_REAL_TENANT=PASS", () => {
    expect(reivindicacao).toContain("INSERT INTO public.shops");
    expect(reivindicacao).toContain("INSERT INTO public.shop_members");
    // a loja nasce em teste: funcao() devolve a definição VIGENTE (migração do teste
    // de 7 dias); antes o teste conferia a versão morta do schema inicial (14 dias)
    expect(reivindicacao).toContain("now()+interval '7 days'");
    expect(reivindicacao).not.toContain("now()+interval '14 days'");
    const teste7 = readFileSync(
      "supabase/migrations/20261124001360_brizu_teste_gratis_7_dias.sql",
      "utf8",
    );
    expect(teste7).toContain("CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim(");
    expect(teste7).toContain(
      "CREATE OR REPLACE FUNCTION public.redeem_pre_registration_claim_scoped(",
    );
    expect(teste7).toContain("now()+interval '7 days'");
  });

  it("CATALOG_SEARCH=PASS", () => {
    expect(busca).toContain("websearch_to_tsquery");
    // aberta ao site (visitante e logado) sem abrir as tabelas
    const acessos = permissoes("FUNCTION public.search_barber_catalog(_query");
    expect(acessos[0]).toMatch(/ FROM PUBLIC;$/);
    expect(acessos).toContainEqual(expect.stringMatching(/ TO anon;$/));
  });

  it("CATALOG_FILTERS=PASS", () => {
    for (const filter of ["_state", "_city", "_neighborhood", "_service", "_availability"]) {
      expect(busca).toContain(filter);
    }
    expect(busca).toContain("OFFSET (SELECT page * page_size FROM args)");
    expect(busca).toContain("LIMIT (SELECT page_size FROM args)");
    expect(busca).toContain("least(48, greatest(1, coalesce(_page_size, 24)))");
  });

  it("SEO quality gate only emits indexable profiles", () => {
    expect(sitemap).toContain('.eq("seo_indexable", true)');
    expect(sitemap).toContain("/${row.slug}");
  });

  it("CROSS_TENANT_ACCESS=0", () => {
    expect(SCHEMA_INICIAL).toContain(
      "ALTER TABLE public.pre_registration_claim_requests ENABLE ROW LEVEL SECURITY;",
    );
    // Na produção o usuário logado tem acesso à tabela, mas o RLS só deixa ver/criar
    // os próprios pedidos (o super admin gerencia todos). Visitante não tem acesso.
    const regras = politicas("public.pre_registration_claim_requests");
    expect(regras).toHaveLength(3);
    for (const regra of regras) {
      expect(regra).toMatch(/requester_id = auth\.uid\(\)|public\.is_super_admin\(auth\.uid\(\)\)/);
    }
    expect(permissoes("ON TABLE public.pre_registration_claim_requests TO anon")).toEqual([]);
    // a vitrine pública lê por uma visão protegida contra vazamento por filtro
    expect(SCHEMA_INICIAL).toContain(
      "CREATE VIEW public.barber_catalog_profiles_scoped WITH (security_invoker='true', security_barrier='true') AS",
    );
  });

  it("keeps invitations disabled during catalog publication", () => {
    expect(SCHEMA_INICIAL).not.toContain("send_enabled=true");
    expect(claimRoute).toContain("Nenhum convite, e-mail ou WhatsApp é enviado por esta etapa.");
  });

  it("blocks AppBarber-branded media", () => {
    expect(fonteCatalogo).toContain("'APPROVED_NO_THIRD_PARTY_BRAND'::text");
    expect(fonteCatalogo).toContain("<> 'APPBARBER'::text");
    // o pg_dump escreve NOT LIKE como !~~
    expect(fonteCatalogo).toContain("!~~ '%appbarber%'::text");
    expect(SCHEMA_INICIAL).toContain("'catalog-media'");
    expect(catalogServer).toContain("createOptimizedSignedImageUrlMap");
    expect(catalogServer).toContain('includes("appbarber")');
    // Sem foto: capa da categoria do Brizu (nunca a arte antiga "DZ23 BARBER").
    expect(profileRoute).toContain("profile.image_url ?? capaPadraoDaEmpresa(profile.ramos)");
    expect(profileRoute).not.toContain("barbershop-banner");
    // Sem foto: ícone próprio do Brizu (nunca mídia de terceiros nem cadeira de barbeiro).
    expect(catalogComponent).toContain('profile.image_url ?? "/brand/brizu-icon.svg"');
  });
});
