import pw from "playwright";
const { chromium } = pw;
const BASE = "https://dz23beleza.com.br",
  EMAIL = "qa-beauty-cnpj@dz23.test",
  PW = "Qa!Cnpj2026#b";
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.fill("#login-email", EMAIL);
await page.fill("#login-password", PW);
await page.getByRole("button", { name: /entrar no sistema/i }).click();
await page.waitForTimeout(5000);
// reach wizard
const cta = page.getByRole("link", { name: /criar meu sal/i }).first();
if (await cta.count()) {
  await cta.click();
  await page.waitForTimeout(3500);
}
await page.waitForSelector("#cnpj", { timeout: 15000 });
await page.waitForTimeout(1500);
// timezone preselected? (bug fix) — check the select trigger shows a value, not placeholder
const tzText = await page
  .locator("#timezone")
  .innerText()
  .catch(() => "");
R.TIMEZONE_AUTOSELECT = /Bras|GMT|Paulo|Manaus|Bahia|Fortaleza|Recife/i.test(tzText)
  ? "PASS"
  : "CHECK: " + tzText;
// CNPJ autofill
await page.fill("#cnpj", "00.000.000/0001-91");
await page.waitForTimeout(4000); // provider round-trip
R.cnpjStatus = await page
  .locator("#cnpj-status")
  .innerText()
  .catch(() => "");
R.tradeName = await page.inputValue("#tradeName").catch(() => "");
R.city = await page.inputValue("#city").catch(() => "");
R.state = await page.inputValue("#state").catch(() => "");
R.addressLine = await page.inputValue("#addressLine").catch(() => "");
R.phone = await page.inputValue("#phone").catch(() => "");
R.zip = await page.inputValue("#zipCode").catch(() => "");
R.CNPJ_ADDRESS_AUTOFILL = R.city && R.state && R.tradeName ? "PASS" : "CHECK";
// ensure required present: if addressLine short, append number; if phone empty, fill
if ((R.addressLine || "").length < 4) {
  await page.fill("#addressLine", "Praca Teste, 100");
}
if (!(R.phone || "").trim()) {
  await page.fill("#phone", "61988887777");
}
// SAVE without manually touching timezone (proves preselect fix)
await page
  .getByRole("button", { name: /salvar e continuar/i })
  .first()
  .click();
await page.waitForTimeout(6000);
await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(4000);
const body = await page.evaluate(() => document.body.innerText);
R.BEAUTY_CNPJ_ONBOARDING_E2E =
  /HOJE|AGENDA|CAIXA/i.test(body) && !/Crie seu sal|Nenhum/i.test(body) ? "PASS" : "FAIL";
R.finalUrl = page.url();
console.log(JSON.stringify(R, null, 2));
await browser.close();
