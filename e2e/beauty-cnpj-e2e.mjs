/**
 * Onboarding do produto BELEZA (não do Brizu) com CNPJ: fuso pré-selecionado,
 * autopreenchimento pelo CNPJ e criação do salão.
 * E2E_BASE é obrigatório (instância do Beleza). Papel: NOVA (conta sem salão).
 * ESCREVE: cria um salão — não pode ser repetido com a mesma conta.
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  talvezCondicao,
  talvezValor,
  talvezTexto,
  talvezEnvio,
  esperarRedeOciosa,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase({
  semPadrao: true,
  motivo: "Este roteiro é do produto Beleza, não do Brizu (localhost:3100).",
});
const CRED = credenciais("NOVA");
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await fazerLogin(page, BASE, CRED);
// reach wizard
const cta = page.getByRole("link", { name: /criar meu sal/i }).first();
// Era 5 s fixos depois do login: espera o CTA OU o próprio formulário (#cnpj).
await talvezCondicao(
  async () => (await cta.count()) > 0 || (await page.locator("#cnpj").count()) > 0,
  { timeout: 15000 },
);
if (await cta.count()) {
  await cta.click();
  // Era 3,5 s fixos: a espera pelo #cnpj logo abaixo já cobre a navegação.
}
await page.waitForSelector("#cnpj", { timeout: 15000 });
// Era 1,5 s de assentamento: espera (até 5 s) o fuso aparecer preenchido.
await talvezCondicao(
  async () =>
    /Bras|GMT|Paulo|Manaus|Bahia|Fortaleza|Recife/i.test(
      await page.locator("#timezone").innerText({ timeout: 500 }),
    ),
  { timeout: 5000 },
);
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
// Era 4 s fixos (ida e volta do provedor): espera o status do CNPJ e a cidade
// preenchida — o que a checagem abaixo exige — até 20 s.
await talvezCondicao(
  async () => (await page.locator("#cnpj-status").innerText({ timeout: 500 })).trim() !== "",
  { timeout: 20000 },
);
await talvezValor(page, "#city", { timeout: 5000 });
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
// Era 6 s fixos: espera a resposta da escrita do salvamento antes de ir ao painel.
await talvezEnvio(page, BASE, () =>
  page
    .getByRole("button", { name: /salvar e continuar/i })
    .first()
    .click(),
);
await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
// Era 4 s fixos: espera texto de painel OU de "sem salão" (sem o termo genérico
// "Nenhum", que um estado vazio do painel mostra antes do conteúdo final) e a
// rede assentar.
await talvezTexto(page, /HOJE|AGENDA|CAIXA|Crie seu sal/i);
await esperarRedeOciosa(page);
const body = await page.evaluate(() => document.body.innerText);
R.BEAUTY_CNPJ_ONBOARDING_E2E =
  /HOJE|AGENDA|CAIXA/i.test(body) && !/Crie seu sal|Nenhum/i.test(body) ? "PASS" : "FAIL";
R.finalUrl = page.url();
imprimirResultado(R, 2);
await browser.close();
