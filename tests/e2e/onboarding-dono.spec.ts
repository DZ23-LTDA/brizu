import { test, expect } from "@playwright/test";
import { entrar } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Quem já tem barbearia não volta para /comecar (o guarda do onboarding). Mora
 * fora de onboarding.spec.ts porque aquele arquivo roda sem trace (o cadastro
 * digita a senha no formulário); este entra pela API e roda com o trace normal.
 */

test.setTimeout(120_000);

test("quem já tem barbearia não é levado de novo para /comecar", async ({ page }) => {
  assertMutableE2ETarget("existing owner onboarding guard");
  const email = requireE2EEnv("E2E_EMAIL");
  const password = requireE2EEnv("E2E_PASSWORD");
  // Reentrar em /comecar com loja criada convidaria a duplicar a barbearia sem
  // querer — e loja duplicada é dado sujo que ninguém desfaz sozinho. Login pela
  // API (a senha não vai para o trace), no contexto de dono.
  await entrar(page, email, password, /\(dono\)/i);

  await page.goto("/comecar");
  await expect(page).toHaveURL(/\/admin/, { timeout: 30_000 });
});
