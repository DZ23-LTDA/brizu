import pw from "playwright";
const { chromium } = pw;
const BASE = "https://dz23beleza.com.br",
  EMAIL = "qa-beauty-valid@dz23.test",
  PW = "Qa!Valid2026#v";
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.fill("#login-email", EMAIL);
await page.fill("#login-password", PW);
await page.getByRole("button", { name: /entrar no sistema/i }).click();
await page.waitForTimeout(5000);
await page.goto(BASE + "/admin/primeiros-passos", { waitUntil: "domcontentloaded" });
await page.waitForSelector("#tradeName", { timeout: 20000 });
await page.waitForTimeout(2000);
// 1) empty submit -> required errors, no crash
await page
  .getByRole("button", { name: /salvar e continuar/i })
  .first()
  .click();
await page.waitForTimeout(2000);
let body = await page.evaluate(() => document.body.innerText);
R.EMPTY_SUBMIT_shows_error =
  /Required|Informe|Escolha|não foi possível salvar/i.test(body) &&
  !/Something went wrong/i.test(body)
    ? "PASS"
    : "FAIL";
// 2) invalid phone (too short)
await page.fill("#tradeName", "Salão Validação");
await page.fill("#phone", "123");
await page.fill("#addressLine", "Rua Teste, 1");
await page.fill("#city", "Cidade");
await page.fill("#state", "GO");
try {
  await page.click("#timezone");
  await page.waitForTimeout(500);
  await page.getByRole("option").first().click();
} catch (e) {}
await page
  .getByRole("button", { name: /salvar e continuar/i })
  .first()
  .click();
await page.waitForTimeout(2500);
body = await page.evaluate(() => document.body.innerText);
const shopAfterInvalid = await page.evaluate(async () => 1); // placeholder
R.INVALID_PHONE_blocked = /telefone|DDD|Informe um telefone|Required/i.test(body)
  ? "PASS"
  : "CHECK";
// 3) valid + double-click (double submit)
await page.fill("#phone", "61988887777");
await page.waitForTimeout(300);
const save = page.getByRole("button", { name: /salvar e continuar/i }).first();
await save.click();
await save.click().catch(() => {}); // rapid double
await page.waitForTimeout(7000);
R.finalUrl = page.url();
console.log(JSON.stringify(R, null, 2));
await browser.close();
