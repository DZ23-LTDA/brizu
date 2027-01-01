import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright config — DZ23 Barber E2E.
 * Smoke roda em CI; suite completa em job manual/agendado.
 *
 *   npm run test:e2e:smoke    → @smoke tag
 *   npm run test:e2e          → tudo
 */
const PORT = Number(process.env.E2E_PORT ?? 8080);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;
const SERIAL_FIXTURE_SPECS =
  /(agenda|agendamento|auth|authed-modules|cancelamento-remarcacao|onboarding|onboarding-dono|realtime)\.spec\.ts/;

export default defineConfig({
  testDir: "./tests/e2e",
  // Os fluxos autenticados compartilham a fixture de agenda. Execução paralela
  // fazia cancelamento, realtime e leitura disputarem as mesmas linhas.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: BASE_URL,
    // O produto é brasileiro e a agenda decide "hoje" pelo fuso do NAVEGADOR.
    // Sem fixar isto, o runner roda em UTC e, depois das 21h de Brasília, a
    // agenda abre no dia seguinte — o teste falha por um off-by-one que nenhum
    // usuário real veria. Fuso e locale explícitos representam quem usa.
    timezoneId: "America/Sao_Paulo",
    locale: "pt-BR",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    {
      name: "mobile-chromium",
      testIgnore: SERIAL_FIXTURE_SPECS,
      use: { ...devices["Pixel 7"] },
    },
    {
      name: "tablet-chromium",
      testIgnore: SERIAL_FIXTURE_SPECS,
      use: { ...devices["iPad (gen 7)"] },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        // recusa sem E2E_SUPABASE_URL; para um app já no ar, diga o endereço em E2E_BASE_URL
        command: `node scripts/e2e/subir-app.mjs --port ${PORT}`,
        url: BASE_URL,
        reuseExistingServer: false,
        timeout: 120_000,
      },
});
