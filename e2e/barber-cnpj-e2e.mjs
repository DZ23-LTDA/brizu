import pw from "playwright";
const { chromium } = pw;
const BASE = "https://www.dz23barber.com.br",
  EMAIL = "qa-barber-cnpj@dz23.test",
  PW = "Qa!Cnpj2026#r";
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.fill("input[type=email]", EMAIL);
await page.fill("input[type=password]", PW);
await page.locator("button[type=submit]").first().click();
await page.waitForTimeout(5000);
await page.goto(BASE + "/comecar", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await page.waitForSelector("#comecar-cnpj", { timeout: 15000 });
// timezone preselected?
const tz = await page
  .locator("#comecar-timezone")
  .innerText()
  .catch(() => "");
R.TIMEZONE_AUTOSELECT = /Bras|GMT|Paulo/i.test(tz) ? "PASS" : "CHECK: " + tz;
// CNPJ autofill
await page.fill("#comecar-cnpj", "00.000.000/0001-91");
await page.waitForTimeout(4000);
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
await page.locator("[data-testid=comecar-criar]").click();
await page.waitForTimeout(7000);
R.finalUrl = page.url();
const body = await page.evaluate(() => document.body.innerText);
R.reachedDashboard =
  /Hoje|Agenda|Painel|Faturamento|Dashboard/i.test(body) && !/Crie sua barbearia/i.test(body)
    ? "PASS"
    : "CHECK";
console.log(JSON.stringify(R, null, 2));
await browser.close();
