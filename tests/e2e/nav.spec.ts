import { test, expect, type Page } from "@playwright/test";

/**
 * Regressão PERMANENTE de navegação do DZ23 Barber.
 *
 * Espelha a auditoria feita no Beauty (âncoras #x na navbar quebravam fora da
 * home). O header do Barber usa NAV_LINKS com rotas reais (desktop e mobile via
 * hambúrguer). Isto trava contra regressão: clicar em qualquer item do menu, a
 * partir de QUALQUER origem (incl. /blog e /blog/:slug), leva à rota certa —
 * nunca fica preso em /blog/*. Cobre back/forward, deep links, desktop+mobile.
 */

const BLOG_SLUG = "como-reduzir-no-show-na-barbearia";
// o artigo vem do banco, e a semente do CI não o tem: rode com E2E_BLOG_PUBLICADO=0
const ARTIGO_PUBLICADO = process.env.E2E_BLOG_PUBLICADO !== "0";

const HEADER_ITEMS: { name: RegExp; path: string }[] = [
  { name: /^funcionalidades$/i, path: "/funcionalidades" },
  { name: /^planos$/i, path: "/planos" },
  { name: /^blog$/i, path: "/blog" },
  { name: /^sobre$/i, path: "/sobre" },
  { name: /^faq$/i, path: "/faq" },
];

const ORIGINS = ["/", "/blog", `/blog/${BLOG_SLUG}`, "/planos", "/termos"];

/**
 * No mobile os links do header ficam atrás do hambúrguer. Abre de forma
 * DETERMINÍSTICA: o clique só surte efeito após a hidratação do React, então
 * re-clica até `aria-expanded=true` (elimina o flaky pré-hidratação).
 */
async function openMenuIfMobile(page: Page): Promise<void> {
  const burger = page.getByRole("button", { name: /menu de navega/i });
  if (!(await burger.isVisible().catch(() => false))) return; // desktop
  await expect(async () => {
    if ((await burger.getAttribute("aria-expanded")) !== "true") await burger.click();
    expect(await burger.getAttribute("aria-expanded")).toBe("true");
  }).toPass({ timeout: 6000 });
}

function consoleErrors(page: Page): string[] {
  const errs: string[] = [];
  page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  page.on("pageerror", (e) => errs.push(e.message));
  return errs;
}

test.describe("Barber — header nav a partir de todas as origens", () => {
  for (const origin of ORIGINS) {
    for (const item of HEADER_ITEMS) {
      test(`@smoke de ${origin} -> ${item.path}`, async ({ page }) => {
        await page.goto(origin);
        await openMenuIfMobile(page);
        await page.getByRole("link", { name: item.name }).first().click();
        await page.waitForURL((u) => new URL(u).pathname.replace(/\/$/, "") === item.path);
        expect(new URL(page.url()).pathname.replace(/\/$/, "")).toBe(item.path);
        expect(page.url()).not.toMatch(/\/blog\/(funcionalidades|planos|sobre|faq)/);
        await expect(page.getByRole("heading").first()).toBeVisible();
      });
    }
  }
});

test.describe("Barber — deep links diretos (refresh-safe)", () => {
  const DEEP = [
    "/",
    "/blog",
    "/planos",
    "/funcionalidades",
    "/sobre",
    "/faq",
    "/contato",
    "/termos",
    "/privacidade",
    "/lgpd",
    "/politica",
  ];
  for (const path of DEEP) {
    test(`@smoke deep link ${path}`, async ({ page }) => {
      const resp = await page.goto(path);
      expect(resp?.status(), `status de ${path}`).toBeLessThan(400);
      await expect(page.getByRole("heading").first()).toBeVisible();
    });
  }

  // publicado, abre e está no sitemap; sem ele, 404 de verdade, e não uma tela vazia
  test(`@smoke deep link /blog/${BLOG_SLUG}`, async ({ page }) => {
    const sitemap = await page.request.get("/sitemap.xml");
    expect(sitemap.status()).toBe(200);
    expect((await sitemap.text()).includes(`/blog/${BLOG_SLUG}</loc>`)).toBe(ARTIGO_PUBLICADO);
    const resp = await page.goto(`/blog/${BLOG_SLUG}`);
    expect(resp?.status()).toBe(ARTIGO_PUBLICADO ? 200 : 404);
    await expect(page.getByRole("heading").first()).toBeVisible();
  });
});

test("@smoke Barber — back/forward preserva rota", async ({ page }) => {
  await page.goto("/");
  await openMenuIfMobile(page);
  await page
    .getByRole("link", { name: /^planos$/i })
    .first()
    .click();
  await page.waitForURL(/\/planos\/?$/);
  await page.goBack();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  await page.goForward();
  await expect.poll(() => new URL(page.url()).pathname.replace(/\/$/, "")).toBe("/planos");
});

test("@smoke Barber — sem erro crítico de console ao navegar de /blog", async ({ page }) => {
  const errs = consoleErrors(page);
  await page.goto("/blog");
  await openMenuIfMobile(page);
  await page
    .getByRole("link", { name: /^planos$/i })
    .first()
    .click();
  await page.waitForURL(/\/planos\/?$/);
  expect(errs.filter((e) => !/favicon|manifest|third-?party|analytics/i.test(e))).toHaveLength(0);
});
