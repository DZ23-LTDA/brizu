import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { definicao, funcao, politicas, SCHEMA_INICIAL } from "../support/schema-brizu";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

/*
 * As regras de BANCO do catálogo são provadas EXECUTANDO o banco em vigor em
 * tests/sql/catalogo-comportamento.sql (npm run test:db-local, na CI), com
 * pré-cadastros próprios criados na transação:
 *   - a visão: só aparece o visível, aprovado e não suspenso; o não
 *     reivindicado fica UNCLAIMED, sem telefone e sem agendamento; a capa pula
 *     mídia de terceiros (caminho com appbarber e marca detectada);
 *   - a busca, como visitante: texto, estado, cidade, serviço, "com
 *     agendamento", página limitada a 48 e deslocamento; anon não lê as tabelas;
 *   - a reivindicação: mantém o slug, cria a loja do dono em teste de 30 dias e
 *     fora do ar, membro owner, serviços ocultos sem repetir nome, convite
 *     usado, perfil UM só no catálogo, segunda tentativa recusada, slug já
 *     ocupado (slug_conflict) e posse não verificada recusados, só o servidor
 *     reivindica, a mesma loja não vira de dois pré-cadastros;
 *   - pedidos de reivindicação, com o privilégio de produção: cada um lê e cria
 *     o seu, ninguém cria, muda ou apaga o do outro, o super admin gerencia
 *     todos; anon sem acesso.
 * Aqui fica o que não é banco em vigor: telas, servidor, sitemap, a cadeia de
 * migrações, a trava de reserva de slug (só uma corrida provaria) e a forma
 * das políticas dos pedidos.
 */
const fonteCatalogo = definicao("CREATE VIEW dz23_public_projection.barber_catalog_profiles WITH");

const profileRoute = readFileSync("src/routes/$slug.tsx", "utf8");
const claimRoute = readFileSync("src/routes/reivindicar.$slug.tsx", "utf8");
// a tela da busca e o cartão de cada loja (R58 F0.3: o cartão mora no lote)
const catalogComponent = ["barber-catalog.tsx", "lote-da-lista.tsx"]
  .map((arquivo) => readFileSync(`src/components/catalog/${arquivo}`, "utf8"))
  .join("\n");
const catalogServer = readFileSync("src/lib/loja/barber-catalog.server.ts", "utf8");
const sitemap = readFileSync("src/lib/marketplace/sitemap.ts", "utf8");
const shopCard = readFileSync("src/components/marketplace/shop-card.tsx", "utf8");
const legacyProfileRoute = readFileSync("src/routes/b.$shopSlug.tsx", "utf8");

describe("public pre-registration catalog contract", () => {
  it("UNCLAIMED_BADGE=PASS", () => {
    expect(profileRoute).toContain("Perfil ainda não reivindicado");
    expect(catalogComponent).toContain("Perfil ainda não reivindicado");
  });

  it("UNCLAIMED_BOOKING_DISABLED=PASS (telas)", () => {
    // uma regra só: loja sem dona, agendamento desligado ou sem loja no sistema não
    // oferece agendamento, nem no cartão nem na barra do pé (celular)
    expect(profileRoute).toContain(
      "const podeAgendar = !unclaimed && Boolean(profile.booking_enabled && profile.shop_id);",
    );
    expect(profileRoute).toContain('const unclaimed = profile.claim_state === "UNCLAIMED";');
    expect(profileRoute).toContain(") : podeAgendar ? (");
    expect(profileRoute).toContain("{podeAgendar ? <BarraDeAgendar slug={profile.slug} /> : null}");
    // nenhum outro link para a agenda escrito na página (o da barra vem do componente)
    expect(profileRoute.split("/agendar/")).toHaveLength(2);
    expect(catalogComponent).toContain("profile.booking_enabled");
    // e a loja precisa estar com o agendamento ligado (visão do catálogo)
    expect(fonteCatalogo).toContain("(s.bookings_enabled = true)");
  });

  it("CLAIM_CTA=PASS", () => {
    // texto genérico: a página serve a qualquer ramo, não só barbearia
    expect(profileRoute).toContain("Este negócio é seu? Reivindicar perfil");
    expect(profileRoute).not.toContain("Esta barbearia é sua");
    expect(claimRoute).toContain("requestBarberProfileClaim");
  });

  it("CLAIM_PRESERVES_SLUG=PASS (links)", () => {
    expect(shopCard).toContain('to="/$slug"');
    expect(legacyProfileRoute).toContain("REDIRECIONAMENTOS_LEGADOS.perfilCurto(");
    const antigo = REDIRECIONAMENTOS_LEGADOS.perfilCurto("loja") as unknown as {
      options: { to?: string };
    };
    expect(antigo.options.to).toBe("/$slug");
  });

  it("a reserva de slug trava por pré-cadastro (só uma corrida provaria)", () => {
    expect(funcao("public.reserve_pre_registration_slug")).toContain("pg_advisory_xact_lock");
  });

  it("a reivindicação recriada na migração do teste de 7 dias cobre as duas versões", () => {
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

  it("SEO quality gate only emits indexable profiles", () => {
    // R22 (migração 20261124002350): os perfis do sitemap saem da função SQL
    // brizu_sitemap_do_marketplace, não mais de um .eq() no app. O filtro vive
    // no corpo da função: só publicados, só os indexáveis, slug único.
    const funcao = readFileSync(
      "supabase/migrations/20261124002350_brizu_sitemap_do_marketplace.sql",
      "utf8",
    );
    const perfis = funcao.slice(funcao.indexOf("publicados AS ("), funcao.indexOf("lugares AS ("));
    expect(perfis).toMatch(/WHERE p\.published = true/);
    expect(perfis).toMatch(/AND u\.seo_indexable = true/);
    expect(perfis).toMatch(/WHERE u\.com_o_slug = 1/);
    // por comportamento, no banco: um perfil publicado e NÃO indexável fica de
    // fora (tests/sql/marketplace-sitemap-num-retrato.sql, r22-escondido)
    const prova = readFileSync("tests/sql/marketplace-sitemap-num-retrato.sql", "utf8");
    expect(prova).toMatch(/'R22 Escondido', 'r22-escondido',[\s\S]*?'MT', true, false\);/);
    expect(prova).toMatch(
      /IF v_perfis @> '\[\{"slug": "r22-escondido"\}\]'::jsonb THEN\s*RAISE EXCEPTION 'perfil não indexável não pode ir ao sitemap';/,
    );
    // o app só publica o que a função devolve, como /<slug>
    expect(sitemap).toContain("path: `/${row.slug}`");
  });

  it("não reivindicado (G4): o cartão não leva à página que dá 404; reivindicar e remover", () => {
    // o nome do cartão só vira link quando a página existe: reivindicado, ou
    // não reivindicado já publicado (mesma regra do loader de /<slug>)
    expect(catalogComponent).toMatch(
      /\{unclaimed && profile\.published !== true \? \(\s*<span[^>]*>\{profile\.name\}<\/span>\s*\) : \(\s*<a\s+href=\{`\/\$\{profile\.slug\}`\}/,
    );
    // o perfil escondido pela plataforma responde "indisponível"; qualquer outro não publicado é 404
    expect(profileRoute).toMatch(
      /profile\.published !== true\) \{[^}]*perfilIndisponivel\([^}]*\} \}\)[^}]*return \{ indisponivel: true as const \};\s*\}\s*throw notFound\(\);\s*\}/,
    );
    expect(catalogComponent).toContain("href={`/reivindicar/${profile.slug}`}");
    expect(catalogComponent).toContain("href={`/remover/${profile.slug}`}");
    expect(profileRoute).toContain("href={`/remover/${profile.slug}`}");
    expect(profileRoute).toContain("Remover este estabelecimento");
  });

  it("CROSS_TENANT_ACCESS=0 (intenção das políticas e visão protegida)", () => {
    // Intenção: o usuário logado só vê/cria os próprios pedidos (o super admin
    // gerencia todos); o comportamento é provado no banco
    // (tests/sql/catalogo-comportamento.sql, migração 001690).
    const regras = politicas("public.pre_registration_claim_requests");
    expect(regras).toHaveLength(3);
    for (const regra of regras) {
      expect(regra).toMatch(/requester_id = auth\.uid\(\)|public\.is_super_admin\(auth\.uid\(\)\)/);
    }
    // a vitrine pública lê por uma visão protegida contra vazamento por filtro
    expect(SCHEMA_INICIAL).toContain(
      "CREATE VIEW public.barber_catalog_profiles_scoped WITH (security_invoker='true', security_barrier='true') AS",
    );
  });

  it("keeps invitations disabled during catalog publication", () => {
    expect(SCHEMA_INICIAL).not.toContain("send_enabled=true");
    expect(claimRoute).toContain("Nenhum convite, e-mail ou WhatsApp é enviado por esta etapa.");
  });

  it("blocks AppBarber-branded media (servidor e telas)", () => {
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
