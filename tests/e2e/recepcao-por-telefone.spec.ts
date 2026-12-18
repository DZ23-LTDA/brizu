import { test, expect } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";
import { escolherDiaNoAgendar } from "./support/agendamento";

/**
 * Recepção que agenda por telefone (jornada J5 do G0-E2E), no navegador real: um
 * cliente NOVO liga; a recepção o cadastra em Clientes (nome e telefone) e marca o
 * horário na Agenda (célula das 10:00 do dia-alvo), escolhendo o cliente recém-
 * cadastrado e o serviço. Depois, um visitante no /agendar da loja não vê mais as
 * 10:00 desse dia (as 10:30 continuam). O executor confere no banco UM cliente com
 * esse telefone e UM agendamento dele às 10:00, com o profissional e o serviço.
 *
 * O cadastro é feito em Clientes: o "Novo agendamento" da Agenda não cadastra
 * cliente (o G0 previa o cadastro rápido dentro dele; achado à parte).
 *
 * Fixture: tests/e2e/fixtures/recepcao-por-telefone.sql (loja sem clientes, a
 * recepção com login por senha). Executor:
 * scripts/e2e/recepcao-por-telefone-banco-local.sh, que confere o banco e apaga
 * tudo pelos IDs.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão da recepção; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

// só pelo executor (que aplica a fixture e confere o banco) e só no projeto desktop.
// Pular não vira falso verde: sem o teste, a conferência do executor reprova
test.skip(
  !process.env.E2E_TELEFONE_TOKEN,
  "roda só por scripts/e2e/recepcao-por-telefone-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_TELEFONE_TOKEN ?? "";
const LOJA = `CI E2E Telefone ${TOKEN}`;
const CLIENTE = "Cliente E2E Telefone";
const PROFISSIONAL = "Profissional E2E Telefone";

test.beforeAll(() => {
  assertMutableE2ETarget("recepção agenda cliente novo por telefone");
  requireE2EEnv("E2E_TELEFONE_TOKEN");
  requireE2EEnv("E2E_TELEFONE_DIA");
  requireE2EEnv("E2E_TELEFONE_CLIENTE");
  requireE2EEnv("E2E_TELEFONE_RECEPCAO_EMAIL");
  requireE2EEnv("E2E_TELEFONE_SENHA");
});

test("a recepção cadastra o cliente novo e marca o horário dele", async ({ browser }) => {
  test.setTimeout(180_000);
  const dia = requireE2EEnv("E2E_TELEFONE_DIA");
  const telefone = requireE2EEnv("E2E_TELEFONE_CLIENTE");
  const { contexto, page } = await navegadorLogado(browser, {
    email: requireE2EEnv("E2E_TELEFONE_RECEPCAO_EMAIL"),
    senha: requireE2EEnv("E2E_TELEFONE_SENHA"),
    contexto: new RegExp(`${LOJA} \\(Recepção\\)`),
  });
  try {
    // 1. o cliente novo, em Clientes
    await page.goto("/admin/clientes");
    await expect(page).toHaveURL((url) => url.pathname === "/admin/clientes");
    await page.getByRole("button", { name: "+ Novo cliente" }).click();
    const cadastro = page.getByRole("dialog", { name: "Cadastrar cliente" });
    await expect(cadastro).toBeVisible();
    await cadastro.getByLabel("Nome").fill(CLIENTE);
    await cadastro.getByLabel("Telefone").fill(telefone);
    await cadastro.getByRole("button", { name: "Salvar" }).click();
    await expect(page.getByText("Cliente cadastrado.").first()).toBeVisible({ timeout: 30_000 });
    await expect(cadastro).toBeHidden();

    // 2. o horário dele, na célula das 10:00 do dia-alvo da Agenda
    await page.goto("/admin/agenda");
    await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
    const aba = page.getByRole("tab", { name: "Dia", exact: true });
    if (await aba.isVisible()) await aba.click();
    await page.getByLabel("Data").fill(dia);
    // os profissionais carregados (a coluna do Dia): antes disso a célula não abre nada
    await expect(page.getByText(PROFISSIONAL).first()).toBeVisible({ timeout: 30_000 });
    await page
      .getByRole("button", { name: `Novo agendamento às 10:00 com ${PROFISSIONAL}` })
      .click();
    const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
    await expect(dialogo).toBeVisible();
    await dialogo.getByRole("combobox").nth(0).click();
    await page.getByRole("option", { name: CLIENTE }).click();
    await dialogo.getByLabel("Serviço").click();
    await page.getByRole("option", { name: /Corte E2E Telefone/ }).click();
    await dialogo.getByRole("button", { name: "Salvar" }).click();
    await expect(page.getByText("Agendamento criado").first()).toBeVisible({ timeout: 30_000 });
    await expect(dialogo).toBeHidden();

    // 3. o próximo cliente, no /agendar, não vê mais as 10:00 desse dia
    const visitante = await browser.newContext({
      baseURL: test.info().project.use.baseURL,
      timezoneId: "America/Sao_Paulo",
      locale: "pt-BR",
      viewport: { width: 1280, height: 800 },
    });
    try {
      const vitrine = await visitante.newPage();
      await vitrine.goto("/agendar/e2e-recepcao-por-telefone");
      await expect(vitrine.getByText(LOJA).first()).toBeVisible({ timeout: 60_000 });
      await vitrine
        .getByText(/Corte E2E Telefone/)
        .first()
        .click();
      await expect(vitrine.getByText(PROFISSIONAL).first()).toBeVisible({ timeout: 30_000 });
      await vitrine.getByText(PROFISSIONAL).first().click();
      await escolherDiaNoAgendar(vitrine, dia);
      // as 10:30 aparecem (a lista carregou); as 10:00 não
      await expect(vitrine.getByRole("button", { name: "10:30", exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(vitrine.getByRole("button", { name: "10:00", exact: true })).toHaveCount(0);
    } finally {
      await visitante.close();
    }
  } finally {
    await contexto.close();
  }
});
