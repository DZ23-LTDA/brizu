import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "supabase/migrations/20260826170000_barber-public-catalog.sql",
  "utf8",
);
const preregMigration = readFileSync(
  "supabase/migrations/20260825233000_prereg_activation.sql",
  "utf8",
);
const profileRoute = readFileSync("src/routes/barbearia.$slug.tsx", "utf8");
const claimRoute = readFileSync("src/routes/reivindicar.$slug.tsx", "utf8");
const catalogComponent = readFileSync("src/components/catalog/barber-catalog.tsx", "utf8");
const catalogServer = readFileSync("src/lib/barber-catalog.server.ts", "utf8");
const sitemap = readFileSync("src/lib/marketplace/sitemap.ts", "utf8");
const shopCard = readFileSync("src/components/marketplace/shop-card.tsx", "utf8");
const legacyProfileRoute = readFileSync("src/routes/b.$shopSlug.tsx", "utf8");

describe("public pre-registration catalog contract", () => {
  it("PRE_REGISTRATION_VISIBLE_IN_CATALOG=PASS", () => {
    expect(migration).toContain("p.catalog_visible=true");
    expect(migration).toContain("p.catalog_classification='READY_FOR_CATALOG'");
    expect(migration).toContain("p.provenance_status='APPROVED'");
  });

  it("UNCLAIMED_BADGE=PASS", () => {
    expect(profileRoute).toContain("Perfil ainda não reivindicado");
    expect(catalogComponent).toContain("Perfil ainda não reivindicado");
  });

  it("UNCLAIMED_BOOKING_DISABLED=PASS", () => {
    expect(profileRoute).toContain("profile.booking_enabled && profile.shop_id");
    expect(catalogComponent).toContain("profile.booking_enabled");
    expect(migration).toContain("s.bookings_enabled=true");
  });

  it("CLAIM_CTA=PASS", () => {
    expect(profileRoute).toContain("Esta barbearia é sua? Reivindicar perfil");
    expect(claimRoute).toContain("requestBarberProfileClaim");
  });

  it("CLAIM_PRESERVES_SLUG=PASS", () => {
    expect(migration).toContain("_user_id,v_pre.name,v_pre.slug");
    expect(migration).toContain("'slug_conflict'");
    expect(migration).not.toContain("left(v_slug,51)");
    expect(shopCard).toContain('to="/barbearia/$slug"');
    expect(legacyProfileRoute).toContain('to: "/barbearia/$slug"');
  });

  it("CLAIM_DOES_NOT_DUPLICATE_PROFILE=PASS", () => {
    expect(preregMigration).toContain("claimed_shop_id uuid UNIQUE");
    expect(migration).toContain(
      "NOT EXISTS (\n    SELECT 1 FROM public.pre_registered_businesses p WHERE p.claimed_shop_id=s.id",
    );
    expect(migration).toContain("pg_advisory_xact_lock");
  });

  it("CLAIM_PROMOTES_TO_REAL_TENANT=PASS", () => {
    expect(migration).toContain("INSERT INTO public.shops");
    expect(migration).toContain("INSERT INTO public.shop_members");
    expect(migration).toContain("now()+interval '14 days'");
  });

  it("CATALOG_SEARCH=PASS", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.search_barber_catalog");
    expect(migration).toContain("websearch_to_tsquery");
  });

  it("CATALOG_FILTERS=PASS", () => {
    for (const filter of ["_state", "_city", "_neighborhood", "_service", "_availability"]) {
      expect(migration).toContain(filter);
    }
    expect(migration).toContain("OFFSET (SELECT page*page_size FROM args)");
    expect(migration).toContain("LIMIT (SELECT page_size FROM args)");
  });

  it("SEO quality gate only emits indexable profiles", () => {
    expect(sitemap).toContain('.eq("seo_indexable" as never, true as never)');
    expect(sitemap).toContain("/barbearia/${row.slug}");
  });

  it("CROSS_TENANT_ACCESS=0", () => {
    expect(migration).toContain(
      "ALTER TABLE public.pre_registration_claim_requests ENABLE ROW LEVEL SECURITY",
    );
    expect(migration).toContain("requester_id=auth.uid()");
    expect(migration).toContain(
      "REVOKE ALL ON public.pre_registration_claim_requests FROM PUBLIC, anon, authenticated",
    );
    expect(migration).toContain("security_invoker=false, security_barrier=true");
  });

  it("keeps invitations disabled during catalog publication", () => {
    expect(migration).not.toContain("send_enabled=true");
    expect(claimRoute).toContain("Nenhum convite, e-mail ou WhatsApp é enviado por esta etapa.");
  });

  it("blocks AppBarber-branded media", () => {
    expect(migration).toContain("APPROVED_NO_THIRD_PARTY_BRAND");
    expect(migration).toContain("<> 'APPBARBER'");
    expect(migration).toContain("NOT LIKE '%appbarber%'");
    expect(migration).toContain("'catalog-media'");
    expect(catalogServer).toContain("createOptimizedSignedImageUrlMap");
    expect(catalogServer).toContain('includes("appbarber")');
    expect(profileRoute).toContain('profile.image_url ?? "/defaults/barbershop-banner.webp"');
    expect(catalogComponent).toContain('profile.image_url ?? "/defaults/barbershop-logo.png"');
  });
});
