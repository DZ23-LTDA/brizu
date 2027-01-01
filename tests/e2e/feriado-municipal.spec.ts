import { writeFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";
import { escolherDiaNoAgendar } from "./support/agendamento";

/**
 * Feriado municipal fechado (fatia 4 do G0-feriados-estaduais-e-municipais), no
 * navegador real: a dona de uma loja em Campinas abre Funcionamento, acha o feriado
 * da cidade na lista "Feriados da sua cidade e do seu estado" e liga o interruptor;
 * depois, um visitante no /agendar da loja escolhe o serviço e o profissional e, no
 * dia do feriado, lê "Sem horários livres neste dia." (nenhum horário para
 * escolher), enquanto o dia seguinte mostra horários. O executor confere no banco o
 * bloqueio da loja inteira cobrindo o dia local e que nenhum agendamento nasceu.
 *
 * Fixture: tests/e2e/fixtures/feriado-municipal.sql. Executor:
 * scripts/e2e/feriado-municipal-banco-local.sh.
 */

// sem trace, captura de tela nem vídeo: o login digita a senha e as chamadas
// seguintes levam o token de sessão; um trace (ou um vídeo) guardaria os dois
test.use({ trace: "off", screenshot: "off", video: "off" });

test.skip(
  !process.env.E2E_FERIADO_TOKEN,
  "roda só por scripts/e2e/feriado-municipal-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_FERIADO_TOKEN ?? "";
const LOJA = `CI E2E Feriado ${TOKEN}`;
const FERIADO = `Feriado E2E ${TOKEN}`;

test.beforeAll(() => {
  assertMutableE2ETarget("feriado municipal fechado");
  requireE2EEnv("E2E_FERIADO_TOKEN");
  requireE2EEnv("E2E_FERIADO_DIA");
  requireE2EEnv("E2E_FERIADO_CONTROLE");
  requireE2EEnv("E2E_FERIADO_SENHA");
  requireE2EEnv("E2E_FERIADO_MARCA");
});

test("feriado municipal: a dona fecha e o cliente não agenda no dia", async ({ browser }) => {
  test.setTimeout(300_000);
  const dia = requireE2EEnv("E2E_FERIADO_DIA");
  const controle = requireE2EEnv("E2E_FERIADO_CONTROLE");

  // 1. a dona liga o feriado da cidade em Funcionamento
  const { contexto, page } = await navegadorLogado(browser, {
    email: "e2e-feriado-dona@teste.invalid",
    senha: requireE2EEnv("E2E_FERIADO_SENHA"),
    contexto: new RegExp(`${LOJA} \\(Dono\\)`),
  });
  try {
    // o painel é da loja desta execução (o nome leva o token)
    await expect(page.getByText(LOJA).filter({ visible: true }).first()).toBeVisible({
      timeout: 60_000,
    });
    await page.goto("/admin/funcionamento");
    const cartao = page
      .getByRole("heading", { name: "Feriados da sua cidade e do seu estado" })
      .locator("xpath=ancestor::*[@aria-busy][1]");
    await expect(cartao.getByText(/Campinas\/SP/)).toBeVisible({
      timeout: 60_000,
    });
    // o feriado pode cair no ano seguinte (fim de dezembro): escolhe o ano dele
    const ano = dia.slice(0, 4);
    const botaoDoAno = cartao
      .getByRole("group", { name: "Ano dos feriados da região" })
      .getByRole("button", { name: ano, exact: true });
    if ((await botaoDoAno.getAttribute("aria-pressed")) !== "true") await botaoDoAno.click();
    await expect(botaoDoAno).toHaveAttribute("aria-pressed", "true");

    const interruptor = cartao.getByRole("switch", {
      name: new RegExp(`^Fechar o estabelecimento em ${FERIADO} \\(`),
    });
    await expect(interruptor).toHaveCount(1, { timeout: 30_000 });
    await expect(interruptor).not.toBeChecked();
    await expect(interruptor).toBeEnabled();
    await interruptor.click();
    // gravou e releu: o mesmo feriado aparece ligado e "Fechado"
    await expect(interruptor).toBeChecked({ timeout: 30_000 });
    const linha = cartao.locator("li").filter({ hasText: FERIADO });
    await expect(linha.getByText("Fechado", { exact: true })).toBeVisible();
    await expect(cartao.getByRole("alert")).toHaveCount(0);
  } finally {
    await contexto.close();
  }

  // 2. o cliente, no /agendar, não acha horário no dia do feriado; no dia seguinte, sim
  const visitante = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    timezoneId: "America/Sao_Paulo",
    locale: "pt-BR",
    viewport: { width: 1280, height: 800 },
  });
  try {
    const vitrine = await visitante.newPage();
    await vitrine.goto("/agendar/e2e-feriado-municipal");
    await expect(vitrine.getByText(LOJA).first()).toBeVisible({ timeout: 60_000 });
    await vitrine.getByText("Corte E2E Feriado").first().click();
    await expect(vitrine.getByText("Profissional E2E Feriado").first()).toBeVisible({
      timeout: 30_000,
    });
    await vitrine.getByText("Profissional E2E Feriado").first().click();

    const horarios = vitrine.getByRole("button", { name: /^\d{2}:\d{2}$/ });
    await escolherDiaNoAgendar(vitrine, dia);
    await expect(vitrine.getByText("Sem horários livres neste dia.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(horarios).toHaveCount(0);

    await vitrine.getByRole("button", { name: /trocar data/i }).click();
    await escolherDiaNoAgendar(vitrine, controle);
    await expect(vitrine.getByRole("button", { name: "10:00", exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(vitrine.getByText("Sem horários livres neste dia.")).toHaveCount(0);

    // o fluxo inteiro rodou: o executor só aceita a conferência do banco com esta marca
    writeFileSync(requireE2EEnv("E2E_FERIADO_MARCA"), TOKEN);
  } finally {
    await visitante.close();
  }
});
