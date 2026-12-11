import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { entrar as entrarComSenha } from "./support/entrar";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Agenda do painel (F26): encaixe fora do expediente, conflito com o Google, os
 * dois juntos e o aviso de loja sem horário, com a dona e com a recepção, no
 * desktop (1280) e no celular (390).
 *
 * Fixture: tests/e2e/fixtures/agenda-expediente.sql (loja com horário 08–20 e
 * compromissos do Google das 14:00 às 15:00 e das 21:00 às 22:00; loja sem
 * horário, 7 dias fechados). Executor: scripts/e2e/agenda-expediente-banco-local.sh,
 * que confere no banco o conjunto exato do que foi gravado, cancelados inclusive
 * (07:00, 14:00 e 21:00 em cada dia-alvo; nada às 07:30, às 21:30 nem na loja sem
 * horário) e apaga tudo pelos IDs no fim.
 *
 * Sem trace automático: o login digita a senha sorteada, e o trace e o relatório
 * HTML guardariam o valor nos artefatos de falha. O trace começa depois do login
 * e só é salvo quando o teste falha.
 */

test.use({ trace: "off" });

// só pelo executor (que aplica a fixture e confere o banco) e só no projeto
// desktop: o spec monta o 1280 e o 390 sozinho. Pular não vira falso verde: sem os
// testes, a conferência do executor não acha os 6 encaixes e reprova
test.skip(
  !process.env.E2E_AGENDA_TOKEN,
  "roda só por scripts/e2e/agenda-expediente-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "o spec cobre o 390 sozinho");
});

const TOKEN = process.env.E2E_AGENDA_TOKEN ?? "";
type Loja = "Com" | "Sem";
type Papel = "Dono" | "Recepção";
const SEM_HORARIO = /ainda não tem horário de funcionamento cadastrado/i;
const PECA = "Peça a quem administra a loja para cadastrar o horário.";
const LINK_HORARIO = /cadastrar o horário de funcionamento/i;
const FORA = /fora do expediente da loja/i;
const GOOGLE = /ocupado na agenda do Google/i;

/**
 * Rótulo do contexto na escolha do login ("<loja> (Dono)"). O nome da loja leva o
 * token da execução: o contexto só existe se o app lê ESTE banco.
 */
function contextoDa(loja: Loja, papel: Papel): RegExp {
  return new RegExp(`CI E2E Agenda ${loja} Horario ${TOKEN} \\(${papel}\\)`);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  assertMutableE2ETarget("agenda: expediente e Google");
  requireE2EEnv("E2E_AGENDA_TOKEN");
});

/**
 * Roda `corpo` num navegador novo (sem cookies), com o tamanho de tela do bloco,
 * já logado no contexto pedido. O trace começa depois do login (sem a senha) e
 * vai para o relatório só se o corpo falhar.
 */
async function comoEquipe(
  browser: Browser,
  papel: Papel,
  loja: Loja,
  celular: boolean,
  corpo: (page: Page) => Promise<void>,
) {
  const contexto = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    timezoneId: "America/Sao_Paulo",
    locale: "pt-BR",
    ...(celular
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1280, height: 800 } }),
  });
  try {
    const page = await contexto.newPage();
    const email = requireE2EEnv(
      papel === "Dono" ? "E2E_AGENDA_DONA_EMAIL" : "E2E_AGENDA_RECEPCAO_EMAIL",
    );
    await entrarComSenha(page, email, requireE2EEnv("E2E_AGENDA_SENHA"), contextoDa(loja, papel));
    // duas lojas por usuário: o painel tem de estar na loja pedida (o nome leva o token)
    await expect(
      page
        .getByText(new RegExp(`CI E2E Agenda ${loja} Horario ${TOKEN}`))
        .filter({ visible: true })
        .first(),
    ).toBeVisible({ timeout: 60_000 });
    await contexto.tracing.start({ screenshots: true, snapshots: true });
    try {
      await corpo(page);
      await contexto.tracing.stop();
    } catch (erro) {
      await contexto.tracing
        .stop({ path: test.info().outputPath("trace.zip") })
        .catch(() => undefined);
      throw erro;
    }
  } finally {
    await contexto.close();
  }
}

/**
 * Abre a Agenda no dia pedido e o diálogo "Novo agendamento" já preenchido, pela
 * célula das 10:00 da grade (padrão) ou pelo botão "Novo" do topo.
 */
async function novoAgendamento(
  page: Page,
  dia: string,
  hora: string,
  pelo: "celula" | "botao" = "celula",
): Promise<Locator> {
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  const aba = page.getByRole("tab", { name: "Dia", exact: true });
  if (await aba.isVisible()) await aba.click();
  await page.getByLabel("Data").fill(dia);
  // os profissionais carregados (a coluna do Dia): antes disso, o "Novo" só avisa
  // que falta profissional e não abre nada
  await expect(page.getByText("Profissional E2E Agenda").first()).toBeVisible({ timeout: 30_000 });
  if (pelo === "botao") {
    await page.getByRole("button", { name: "Novo", exact: true }).click();
  } else {
    // a célula das 10:00 da grade (existe nas duas lojas)
    await page
      .getByRole("button", { name: "Novo agendamento às 10:00 com Profissional E2E Agenda" })
      .click();
  }
  const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
  await expect(dialogo).toBeVisible();
  await dialogo.locator('input[type="time"]').fill(hora);
  await dialogo.getByRole("combobox").nth(0).click();
  await page.getByRole("option", { name: "Cliente E2E Agenda" }).click();
  await dialogo.getByRole("combobox").nth(1).click();
  await page.getByRole("option", { name: /Corte E2E Agenda/ }).click();
  return dialogo;
}

/** Hoje no fuso da loja, "AAAA-MM-DD". */
function hojeNaLoja(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/**
 * Abre a Semana do dia pedido (a Semana começa na semana de hoje, de domingo a
 * sábado; avança uma se o dia cair depois) e clica na célula das 10:00 desse dia.
 */
async function celulaDaSemana(page: Page, dia: string): Promise<Locator> {
  await page.goto("/admin/agenda");
  await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
  // os profissionais carregados (a coluna do Dia): antes disso, a célula da Semana
  // só avisa que falta profissional e não abre nada
  await expect(page.getByText("Profissional E2E Agenda").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("tab", { name: "Semana", exact: true }).click();
  const hoje = hojeNaLoja();
  const domingo = new Date(`${hoje}T12:00:00Z`);
  domingo.setUTCDate(domingo.getUTCDate() - domingo.getUTCDay());
  const sabado = new Date(domingo);
  sabado.setUTCDate(sabado.getUTCDate() + 6);
  if (dia > sabado.toISOString().slice(0, 10)) {
    await page.getByRole("button", { name: "Próxima semana" }).click();
  }
  // rótulo da célula: "Novo agendamento em <dia da semana>, <dd> às 10:00"
  const dd = dia.slice(8, 10);
  await page
    .getByRole("button", { name: new RegExp(`^Novo agendamento em .*${dd} às 10:00$`) })
    .click();
  const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
  await expect(dialogo).toBeVisible();
  await dialogo.getByRole("combobox").nth(0).click();
  await page.getByRole("option", { name: "Cliente E2E Agenda" }).click();
  await dialogo.getByRole("combobox").nth(1).click();
  await page.getByRole("option", { name: /Corte E2E Agenda/ }).click();
  return dialogo;
}

/** O aviso que a equipe confirma ("Marcar mesmo assim?"). */
function aviso(page: Page): Locator {
  return page.getByRole("alertdialog", { name: "Marcar mesmo assim?" });
}

/** Espera o aviso aberto com o texto do motivo. */
async function avisoCom(page: Page, motivo: RegExp): Promise<Locator> {
  const a = aviso(page);
  await expect(a).toBeVisible({ timeout: 30_000 });
  await expect(a).toContainText(motivo);
  return a;
}

/** Confirma o aviso aberto, já com o texto do motivo conferido. */
async function confirmar(page: Page, motivo: RegExp) {
  const a = await avisoCom(page, motivo);
  await a.getByRole("button", { name: "Marcar mesmo assim" }).click();
}

/** "Voltar" no aviso: fecha o aviso e devolve ao diálogo, sem gravar. */
async function voltar(page: Page, motivo: RegExp, dialogo: Locator) {
  const a = await avisoCom(page, motivo);
  await a.getByRole("button", { name: "Voltar" }).click();
  await expect(a).toBeHidden();
  await expect(dialogo).toBeVisible();
}

// a Semana recusava dia fechado e fora do horário antes de abrir o diálogo (sobra
// de antes da 2370): agora segue a mesma regra do Dia e do "Novo"
test.describe("desktop 1280, Semana", () => {
  test("dia fechado de uma loja com expediente: a dona confirma o encaixe", async ({ browser }) => {
    test.setTimeout(180_000);
    await comoEquipe(browser, "Dono", "Com", false, async (page) => {
      const dialogo = await celulaDaSemana(page, requireE2EEnv("E2E_AGENDA_DIA3"));
      await dialogo.getByRole("button", { name: "Salvar" }).click();
      await confirmar(page, FORA);
      await expect(page.getByText("Agendamento criado").first()).toBeVisible({ timeout: 30_000 });
    });
  });
});

for (const celular of [false, true]) {
  const tela = celular ? "celular 390" : "desktop 1280";
  // dias distintos por tela: os encaixes de um bloco não ocupam os do outro
  const dia = () => requireE2EEnv(celular ? "E2E_AGENDA_DIA2" : "E2E_AGENDA_DIA1");

  test.describe(tela, () => {
    test.beforeEach(() => test.setTimeout(180_000));

    test("loja sem horário: a dona vê o link e chega nos horários", async ({ browser }) => {
      await comoEquipe(browser, "Dono", "Sem", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "10:00");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        const a = await avisoCom(page, SEM_HORARIO);
        await expect(a.getByText(PECA)).toHaveCount(0);
        await a.getByRole("link", { name: LINK_HORARIO }).click();
        await expect(page).toHaveURL(/\/admin\/configuracoes\?aba=horarios/, { timeout: 30_000 });
        await expect(page.getByRole("heading", { name: "Horários de funcionamento" })).toBeVisible({
          timeout: 30_000,
        });
      });
    });

    // o botão "Novo" do topo dizia "A loja não abre neste dia" na loja sem nenhum
    // horário e nunca chegava a este aviso: agora leva ao mesmo aviso e ao mesmo
    // caminho por papel da célula
    test("loja sem horário, pelo botão Novo: a dona vê o link dos horários", async ({
      browser,
    }) => {
      await comoEquipe(browser, "Dono", "Sem", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "10:00", "botao");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        const a = await avisoCom(page, SEM_HORARIO);
        await expect(a.getByRole("link", { name: LINK_HORARIO })).toBeVisible();
        await expect(a.getByText(PECA)).toHaveCount(0);
        await voltar(page, SEM_HORARIO, dialogo);
      });
    });

    test("loja sem horário, pelo botão Novo: a recepção sabe a quem pedir", async ({ browser }) => {
      await comoEquipe(browser, "Recepção", "Sem", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "10:00", "botao");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        const a = await avisoCom(page, SEM_HORARIO);
        await expect(a.getByText(PECA)).toBeVisible();
        await expect(a.getByRole("link", { name: LINK_HORARIO })).toHaveCount(0);
        await voltar(page, SEM_HORARIO, dialogo);
      });
    });

    test("loja sem horário: a recepção sabe a quem pedir e continua na agenda", async ({
      browser,
    }) => {
      await comoEquipe(browser, "Recepção", "Sem", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "10:00");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        const a = await avisoCom(page, SEM_HORARIO);
        await expect(a.getByText(PECA)).toBeVisible();
        await expect(a.getByRole("link", { name: LINK_HORARIO })).toHaveCount(0);
        // o Voltar devolve ao diálogo, na agenda; nada foi gravado (o executor confere)
        await voltar(page, SEM_HORARIO, dialogo);
        await expect(page).toHaveURL((url) => url.pathname === "/admin/agenda");
      });
    });

    test("fora do expediente: Voltar não grava", async ({ browser }) => {
      await comoEquipe(browser, "Dono", "Com", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "07:30");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        await voltar(page, FORA, dialogo);
        await dialogo.getByRole("button", { name: "Cancelar" }).click();
        await expect(dialogo).toBeHidden();
        await expect(page.getByText("Agendamento criado")).toHaveCount(0);
      });
    });

    test("fora do expediente: a recepção confirma o encaixe", async ({ browser }) => {
      await comoEquipe(browser, "Recepção", "Com", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "07:00");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        await confirmar(page, FORA);
        await expect(page.getByText("Agendamento criado").first()).toBeVisible({ timeout: 30_000 });
      });
    });

    test("conflito com o Google: a dona confirma", async ({ browser }) => {
      await comoEquipe(browser, "Dono", "Com", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "14:00");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        await confirmar(page, GOOGLE);
        await expect(page.getByText("Agendamento criado").first()).toBeVisible({ timeout: 30_000 });
      });
    });

    test("fora do expediente e Google juntos: Voltar no segundo aviso não grava", async ({
      browser,
    }) => {
      await comoEquipe(browser, "Dono", "Com", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "21:30");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        // confirmar o expediente não basta: o Google ainda pede confirmação, e o
        // Voltar nele não deixa nada no banco (o executor confere às 21:30)
        await confirmar(page, FORA);
        await voltar(page, GOOGLE, dialogo);
        await dialogo.getByRole("button", { name: "Cancelar" }).click();
        await expect(dialogo).toBeHidden();
        await expect(page.getByText("Agendamento criado")).toHaveCount(0);
      });
    });

    test("fora do expediente e Google juntos: duas confirmações, nessa ordem", async ({
      browser,
    }) => {
      await comoEquipe(browser, "Dono", "Com", celular, async (page) => {
        const dialogo = await novoAgendamento(page, dia(), "21:00");
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        // o banco confere o expediente antes do Google
        await confirmar(page, FORA);
        await confirmar(page, GOOGLE);
        await expect(page.getByText("Agendamento criado").first()).toBeVisible({ timeout: 30_000 });
      });
    });
  });
}
