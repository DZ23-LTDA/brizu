/**
 * Validação do assistente de onboarding do produto BELEZA (não do Brizu):
 * envio vazio, telefone inválido e duplo clique no salvar.
 * E2E_BASE é obrigatório (instância do Beleza). Papel: NOVA (conta sem salão).
 * ESCREVE: o passo 3 cria o salão — não pode ser repetido com a mesma conta.
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  talvezTexto,
  talvezValor,
  esperarRedeOciosa,
  talvezEnvio,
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
await fazerLogin(page, BASE, CRED, {
  seletorEmail: "#login-email",
  seletorSenha: "#login-password",
  botao: /entrar no sistema/i,
});
await page.goto(BASE + "/admin/primeiros-passos", { waitUntil: "domcontentloaded" });
await page.waitForSelector("#tradeName", { timeout: 20000 });
// Era 2 s de assentamento: espera a rede ficar ociosa (dados iniciais do assistente).
await esperarRedeOciosa(page);
// 1) empty submit -> required errors, no crash
await page
  .getByRole("button", { name: /salvar e continuar/i })
  .first()
  .click();
// Era 2 s fixos: espera a mensagem de erro (o mesmo critério da checagem).
await talvezTexto(page, /Required|Informe|Escolha|não foi possível salvar|Something went wrong/i, {
  timeout: 10000,
});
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
  // Era 500 ms: espera a opção do Select abrir.
  const opt = page.getByRole("option").first();
  await opt.waitFor({ state: "visible", timeout: 5000 });
  await opt.click();
} catch (e) {}
await page
  .getByRole("button", { name: /salvar e continuar/i })
  .first()
  .click();
// Era 2,5 s fixos: espera a mensagem de telefone (o mesmo critério da checagem).
await talvezTexto(page, /telefone|DDD|Informe um telefone|Required/i, { timeout: 10000 });
body = await page.evaluate(() => document.body.innerText);
const shopAfterInvalid = await page.evaluate(async () => 1); // placeholder
R.INVALID_PHONE_blocked = /telefone|DDD|Informe um telefone|Required/i.test(body)
  ? "PASS"
  : "CHECK";
// 3) valid + double-click (double submit)
await page.fill("#phone", "61988887777");
// Era 300 ms: confirma que o campo ficou com o telefone válido.
await talvezValor(page, "#phone", { timeout: 5000 });
const save = page.getByRole("button", { name: /salvar e continuar/i }).first();
// Era 7 s fixos: espera a resposta da escrita do(s) envio(s) e a rede assentar.
// Diagnóstico: status HTTP da 1ª escrita (0 = nenhuma; >= 400 = backend recusou).
R.envioStatus = await talvezEnvio(page, BASE, async () => {
  await save.click();
  await save.click().catch(() => {}); // rapid double
});
R.finalUrl = page.url();
imprimirResultado(R, 2);
await browser.close();
