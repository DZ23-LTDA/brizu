import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Fluxo autenticado do operador: entrar, ver a agenda, e enxergar o
 * agendamento que existe no banco.
 *
 * A régua aqui é dado real. Uma tela que renderiza a grade vazia passa num
 * teste de "carregou"; só não passa num teste que exige ver o agendamento que
 * está no banco. Foi exatamente esse o defeito das telas-casca desta missão.
 */

const PROFISSIONAL = process.env.E2E_PRO_NAME ?? "Profissional E2E";
const CLIENTE = process.env.E2E_CLIENT_NAME ?? "Cliente E2E";

/**
 * Entra e escolhe o contexto de LOJA.
 *
 * Uma conta que é dona de salão e também cliente cai em `/escolher-contexto`.
 * Sem escolher, o guard do admin manda para `/app` — comportamento correto, mas
 * que faz um teste ingênuo concluir que "a agenda não carrega". A escolha faz
 * parte do fluxo real do operador.
 */
async function entrar(page: Page) {
  assertMutableE2ETarget("agenda authenticated journey");
  const email = requireE2EEnv("E2E_EMAIL");
  const password = requireE2EEnv("E2E_PASSWORD");
  await page.goto("/login");
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(email);
  await page.getByLabel(/senha/i).first().fill(password);
  await page
    .getByRole("button", { name: /entrar|login|acessar/i })
    .first()
    .click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 25_000 });

  if (/escolher-contexto/.test(page.url())) {
    await page
      .getByRole("button", { name: /dono|propriet/i })
      .first()
      .click();
    await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 20_000 });
  }
}

test("operador entra e a agenda carrega sem erro", async ({ page }) => {
  const errosDeConsole: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errosDeConsole.push(m.text());
  });

  await entrar(page);
  await page.goto("/admin/agenda");
  await expect(page.locator("body")).toBeVisible();

  // Erro de leitura não pode virar "agenda vazia" em silêncio.
  await expect(page.getByText(/erro ao carregar|falha na comunica/i)).toHaveCount(0);

  // Falha de rede/permissão aparece no console antes de aparecer na tela.
  const relevantes = errosDeConsole.filter((e) => /permission denied|401|403|PGRST/i.test(e));
  expect(relevantes, `erros de permissão no console: ${relevantes.join(" | ")}`).toHaveLength(0);
});

test("a agenda mostra o agendamento que existe no banco", async ({ page }) => {
  await entrar(page);
  await page.goto("/admin/agenda");

  // O fixture tem um agendamento amanhã às 10h. Navego um dia para frente.
  const proximo = page.getByRole("button", { name: /próximo|proximo|next/i }).first();
  if (await proximo.isVisible().catch(() => false)) {
    await proximo.click();
  }

  await expect(
    page.getByText(new RegExp(`${CLIENTE}|${PROFISSIONAL}|Corte E2E`, "i")).first(),
  ).toBeVisible({ timeout: 20_000 });
});

test("painel do dia não inventa número quando não sabe", async ({ page }) => {
  await entrar(page);
  await page.goto("/admin/hoje");
  await expect(page.locator("body")).toBeVisible();

  // "Simulação de ausência do Quest" e afins não podem sobreviver em produção.
  await expect(
    page.getByText(/simula[çc][ãa]o|backend indispon[íi]vel|aguardando conex/i),
  ).toHaveCount(0);
});

test("cliente final não enxerga o painel administrativo", async ({ page, context }) => {
  await context.clearCookies();
  await page.goto("/admin/financeiro/recebimentos");
  // Sem sessão: nada de dado financeiro na tela, e destino terminal.
  await expect(page.getByText(/R\$\s?\d/).first()).toHaveCount(0);
});
