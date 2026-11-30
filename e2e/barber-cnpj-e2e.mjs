/**
 * Onboarding Brizu (/comecar) com CNPJ: fuso pré-selecionado, autopreenchimento
 * do endereço pelo CNPJ e criação da loja.
 * Papel: NOVA (conta sem loja). ESCREVE: cria uma loja — a conta deixa de ser
 * "nova" e o roteiro não pode ser repetido com ela sem limpar o banco.
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  esperarSeletor,
  talvezCondicao,
  talvezUrl,
  talvezTexto,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase();
const CRED = credenciais("NOVA");
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await fazerLogin(page, BASE, CRED);
await page.goto(BASE + "/comecar", { waitUntil: "domcontentloaded" });
await page.waitForSelector("#comecar-cnpj", { timeout: 15000 });
// Era 2,5 s fixos de assentamento: espera (até 5 s) o fuso aparecer preenchido.
await talvezCondicao(
  async () =>
    /Bras|GMT|Paulo/i.test(await page.locator("#comecar-timezone").innerText({ timeout: 500 })),
  { timeout: 5000 },
);
// timezone preselected?
const tz = await page
  .locator("#comecar-timezone")
  .innerText()
  .catch(() => "");
R.TIMEZONE_AUTOSELECT = /Bras|GMT|Paulo/i.test(tz) ? "PASS" : "CHECK: " + tz;
// CNPJ autofill
await page.fill("#comecar-cnpj", "00.000.000/0001-91");
// Era 4 s fixos: espera (até 20 s) o provedor de CNPJ preencher nome, cidade e
// UF — exatamente os campos que a checagem abaixo exige.
await talvezCondicao(
  async () => {
    for (const sel of ["#comecar-nome", "#comecar-cidade", "#comecar-uf"]) {
      if (!(await page.inputValue(sel, { timeout: 1000 })).trim()) return false;
    }
    return true;
  },
  { timeout: 20000, descricao: "autopreenchimento do CNPJ" },
);
R.cnpjStatus = await page
  .locator("text=/Dados encontrados|CNPJ/i")
  .first()
  .innerText()
  .catch(() => "");
R.nome = await page.inputValue("#comecar-nome").catch(() => "");
R.cidade = await page.inputValue("#comecar-cidade").catch(() => "");
R.uf = await page.inputValue("#comecar-uf").catch(() => "");
R.endereco = await page.inputValue("#comecar-endereco").catch(() => "");
R.CNPJ_ADDRESS_AUTOFILL = R.nome && R.cidade && R.uf ? "PASS" : "CHECK";
// MANUAL_EDIT_PRESERVED: change nome, then it must stay
await page.fill("#comecar-nome", "Barbearia CNPJ QA");
// create
await esperarSeletor(page, "[data-testid=comecar-criar]");
await page.locator("[data-testid=comecar-criar]").click();
// Era 7 s fixos: espera sair de /comecar e o painel mostrar texto de dashboard.
await talvezUrl(page, (u) => !/\/comecar\/?$/.test(u.pathname), { timeout: 30000 });
await talvezTexto(page, /Hoje|Agenda|Painel|Faturamento|Dashboard/i, { timeout: 20000 });
R.finalUrl = page.url();
const body = await page.evaluate(() => document.body.innerText);
R.reachedDashboard =
  /Hoje|Agenda|Painel|Faturamento|Dashboard/i.test(body) && !/Crie sua barbearia/i.test(body)
    ? "PASS"
    : "CHECK";
imprimirResultado(R, 2);
await browser.close();
