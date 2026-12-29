/**
 * "Continuar por aqui", do e-mail com o código do primeiro e-mail (item 1.305), com o Auth de verdade, em 390 px:
 *   1. abrir sem tocar, como faz o leitor automático de e-mail, não manda o link a servidor nenhum nem o gasta;
 *   2. link vencido não abre o formulário, e com a data trocada o servidor recusa;
 *   3. o link bom põe o e-mail e a senha na conta de quem abriu, e ela entra com eles;
 *   4. o mesmo link, já usado, é recusado em outra conta, que fica como estava.
 * No GitHub nenhum e-mail do Brizu sai: o link é assinado aqui, com o segredo sorteado para o job.
 * Rodar só por scripts/e2e/troca-de-numero-banco-local.sh, que confere o banco e apaga as contas.
 */
import { createHmac, randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { abrirContexto, conferirAxe, LARGURAS } from "./support/axe";
import { entrarPeloWhatsapp } from "./support/entrada-pelo-whatsapp";
import { medirTela } from "./support/medidas-de-tela";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { sessaoPelaApi } from "./support/sessao-pela-api";

// o trace guardaria os links, os códigos e as sessões
test.use({ trace: "off", screenshot: "off" });
test.skip(!process.env.E2E_CAIXA, "roda só por scripts/e2e/troca-de-numero-banco-local.sh");

const PAGINA = "/auth/email-da-conta";
const UM_DIA = 86_400;
const RECUSADO = "Não foi possível usar este link";

type Conteudo = { email: string; vence: number; id: string };
const emBase = (c: Conteudo) => Buffer.from(JSON.stringify(c)).toString("base64url");

/** A mesma assinatura de src/lib/conta/link-da-caixa.server.ts: se ela mudar lá, o link bom daqui deixa de valer. */
function assinar(c: Conteudo): string {
  const texto = JSON.stringify(["primeiro_email", c.email, c.vence, c.id]);
  return createHmac("sha256", requireE2EEnv("E2E_OTP_SEGREDO"))
    .update(`link-da-caixa:${texto}`)
    .digest("hex");
}

function novoLink(email: string, segundos: number) {
  const c = { email, vence: Math.floor(Date.now() / 1000) + segundos, id: randomUUID() };
  return { conteudo: c, token: `${emBase(c)}.${assinar(c)}` };
}

/** Aba nova a cada vez: na mesma página, trocar só o que vem depois do # não recarrega. */
async function abrirLink(contexto: BrowserContext, token: string) {
  const page = await contexto.newPage();
  const comOLink: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes(token) || r.postData()?.includes(token)) comOLink.push(r.method());
  });
  await page.goto(`${PAGINA}#${token}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached({ timeout: 60_000 });
  // o que a página faz sozinha tem de ter acabado, inclusive dizer ao banco que aparelho é este
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  return { page, comOLink };
}

const titulo = (page: Page, nome: string) => page.getByRole("heading", { level: 1, name: nome });

const aviso = (page: Page) => page.getByRole("main").getByRole("alert");

async function guardar(page: Page, senha: string) {
  await page.getByLabel("Senha nova", { exact: true }).fill(senha);
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
}

test("o link do e-mail serve uma vez, e só pelo toque de quem o abriu", async ({ browser }) => {
  test.setTimeout(300_000);
  assertMutableE2ETarget("primeiro e-mail pelo link");
  const caixa = requireE2EEnv("E2E_CAIXA");
  const senha = `E2e-${randomUUID()}`;
  const bom = novoLink(caixa, UM_DIA);

  // 1. sem conta aberta, como o leitor automático: a página pede para entrar
  const leitor = await abrirContexto(browser, LARGURAS[0], "light");
  const lida = await abrirLink(leitor, bom.token);
  await expect(titulo(lida.page, "Entre primeiro na sua conta")).toBeVisible();
  await expect(lida.page, "o que prova sai da barra").toHaveURL(new RegExp(`${PAGINA}$`));
  await conferirAxe(lida.page, "primeiro e-mail pelo link, sem conta aberta");
  expect(lida.comOLink, "abrir não manda o link a ninguém").toEqual([]);
  await leitor.close();

  // e com a conta aberta: o formulário aparece, e nada anda sem o toque
  const dela = await entrarPeloWhatsapp(browser, requireE2EEnv("E2E_COM_LINK"));
  const espiada = await abrirLink(dela.contexto, bom.token);
  await expect(espiada.page.getByText(caixa)).toBeVisible();
  await conferirAxe(espiada.page, "primeiro e-mail pelo link, claro");
  const medidas = await medirTela(espiada.page, true);
  expect(medidas.estouro, "barra de rolagem horizontal").toBeNull();
  expect(medidas.foraDaTela, "elementos fora da tela").toEqual([]);
  expect(medidas.alvosPequenos, "controles com menos de 44 px").toEqual([]);
  expect(espiada.comOLink, "abrir não manda o link a ninguém").toEqual([]);
  await espiada.page.close();

  // 2. vencido: a tela avisa. Com a data trocada, a assinatura não bate
  const vencido = novoLink(caixa, -60);
  const velha = await abrirLink(dela.contexto, vencido.token);
  await expect(titulo(velha.page, "Este link não vale mais")).toBeVisible();
  await velha.page.close();
  const adiado = { ...vencido.conteudo, vence: vencido.conteudo.vence + UM_DIA };
  const forjada = await abrirLink(
    dela.contexto,
    `${emBase(adiado)}.${vencido.token.split(".")[1]}`,
  );
  await expect(forjada.page.getByText(caixa)).toBeVisible();
  await guardar(forjada.page, senha);
  await expect(aviso(forjada.page)).toContainText(RECUSADO, { timeout: 30_000 });
  await forjada.page.close();

  // 3. o link bom, que já tinha sido aberto duas vezes, ainda vale
  const certa = await abrirLink(dela.contexto, bom.token);
  await expect(certa.page.getByText(caixa)).toBeVisible();
  await guardar(certa.page, senha);
  await expect(certa.page).toHaveURL(/\/login/, { timeout: 60_000 });
  expect(certa.comOLink, "o toque manda o link: a conferência lá de cima enxerga").not.toEqual([]);
  const entrou = await sessaoPelaApi(caixa, senha);
  expect(entrou.user.id, "o e-mail entrou na conta de quem abriu o link").toBe(dela.conta);
  await dela.contexto.close();

  // 4. usado: outra conta não o aproveita
  const outra = await entrarPeloWhatsapp(browser, requireE2EEnv("E2E_SEM_LINK"), "dark");
  expect(outra.conta).not.toBe(dela.conta);
  const repetida = await abrirLink(outra.contexto, bom.token);
  await expect(repetida.page.getByText(caixa)).toBeVisible();
  await guardar(repetida.page, senha);
  await expect(aviso(repetida.page)).toContainText(RECUSADO, { timeout: 30_000 });
  await conferirAxe(repetida.page, "primeiro e-mail pelo link, recusado, escuro");
  await outra.contexto.close();
});
