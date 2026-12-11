import { test, expect, type Page, type ConsoleMessage } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Regressão PERMANENTE dos módulos administrativos autenticados do DZ23 Barber.
 *
 * Nasceu da varredura funcional autenticada (2026-08-23), que encontrou 3 erros
 * de runtime só visíveis logado:
 *   - /admin/agenda: barber_waiting_list consultado com colunas inexistentes (400);
 *   - /admin/acessos: embed profiles!shop_members sem FK entre as tabelas (400);
 *   - /admin/blog: painel de automação chamava endpoint platform-only -> 403.
 *
 * O teste loga com uma conta DEMO (credenciais só por env — nunca no git) e
 * exige que essas rotas carreguem SEM erro de console e SEM 4xx/5xx da API.
 *
 * Requer as credenciais compartilhadas E2E_EMAIL/E2E_PASSWORD apontando para
 * uma conta owner de QA. A execução falha de forma explícita quando a fixture
 * não foi preparada, em vez de transformar ausência de credencial em sucesso.
 */

const CONTEXT_SHOP = process.env.E2E_CONTEXT_SHOP?.trim();

const noise =
  /favicon|third-party cookie|ResizeObserver|Download the React DevTools|preload|Manifest|\[vite\]|realtime/i;

const FIXED_ROUTES = [
  { path: "/admin/agenda", heading: /^agenda$/i },
  { path: "/admin/acessos", heading: /^acessos$/i },
];

async function entrarComoOwner(page: Page) {
  const email = requireE2EEnv("E2E_EMAIL");
  const password = requireE2EEnv("E2E_PASSWORD");
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30000 });

  if (/escolher-contexto/.test(page.url())) {
    const contextCard = CONTEXT_SHOP
      ? page.locator('[role="button"]', { hasText: CONTEXT_SHOP }).first()
      : page.getByRole("button", { name: /dono|propriet/i }).first();
    await expect(contextCard, "a fixture deve oferecer um contexto owner").toBeVisible();
    await contextCard.click();
    await page.waitForURL(/\/admin/, { timeout: 20000 });
  }
}

test.describe("módulos autenticados — sem erro de runtime", () => {
  test.describe.configure({ timeout: 60_000 });

  test("agenda e acessos carregam limpos para o owner", async ({ page }) => {
    assertMutableE2ETarget("authenticated admin modules");
    const consoleErrors: string[] = [];
    const apiErrors: { route: string; status: number; url: string }[] = [];
    const onConsole = (m: ConsoleMessage) => {
      if (m.type() === "error" && !noise.test(m.text())) consoleErrors.push(m.text());
    };
    page.on("console", onConsole);
    page.on("response", (r) => {
      const s = r.status();
      const u = r.url();
      if (s >= 400 && /supabase|\/api\//.test(u) && !noise.test(u)) {
        apiErrors.push({ route: page.url(), status: s, url: u });
      }
    });

    await entrarComoOwner(page);

    for (const route of FIXED_ROUTES) {
      const before = apiErrors.length;
      await page.goto(route.path, { waitUntil: "domcontentloaded" });
      expect(new URL(page.url()).pathname, `${route.path} deve permanecer na rota`).toBe(
        route.path,
      );
      await expect(page.getByRole("heading", { name: route.heading }).first()).toBeVisible({
        timeout: 20_000,
      });
      await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      const routeApi = apiErrors.slice(before);
      expect(routeApi, `4xx/5xx de API em ${route.path}: ${JSON.stringify(routeApi)}`).toHaveLength(
        0,
      );
    }
    expect(consoleErrors, `erros de console: ${consoleErrors.join(" | ")}`).toHaveLength(0);
  });

  test("owner sem papel de plataforma é redirecionado para fora do blog", async ({ page }) => {
    assertMutableE2ETarget("platform blog authorization boundary");
    await entrarComoOwner(page);
    await page.goto("/admin/blog", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL((url) => url.pathname === "/admin", { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: /^blog$/i })).toHaveCount(0);
  });
});
