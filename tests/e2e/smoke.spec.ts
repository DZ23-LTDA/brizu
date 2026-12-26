import { test, expect } from "@playwright/test";

/**
 * Smoke E2E — apenas valida que a home pública responde e renderiza algo visível.
 * Os fluxos reais (busca, agendamento, admin, claim) virão na Fase 5.
 */
test("@smoke home pública carrega", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.ok()).toBeTruthy();
  await expect(page.locator("body")).toBeVisible();
});
