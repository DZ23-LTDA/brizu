/**
 * E2E — cupom aplicado numa comanda REAL do DZ23 Barber.
 *
 * Irmão do `beauty-coupon.mjs`. Prova pela interface que o cupom sai do
 * cadastro e vira desconto de verdade — e que a comanda FECHA mesmo quando o
 * cupom é recusado, porque perder a venda por causa de um código seria pior.
 *
 * Depois de `dz23_close_comanda`, o navegador não escreve mais o fechamento:
 * manda o CÓDIGO e a forma de pagamento, e o servidor decide valor, desconto e
 * lançamento no caixa — os quatro passos numa transação só.
 *
 * Preparo: barbearia de teste com cupom `percent` valor 10 e `max_uses = 2`, e
 * um usuário dono. APAGUE os dois ao final — este script escreve em produção.
 */
import pw from "playwright";
const { chromium } = pw;
const EMAIL = process.env.EMAIL,
  PW = process.env.PW,
  BASE = "https://www.dz23barber.com.br";
const CUPOM = process.env.CUPOM || "QAB2E10";
const VALOR_ITEM = process.env.VALOR_ITEM || "100,00";
const DESCONTO_ESPERADO = Number(process.env.DESCONTO_ESPERADO || 1000);

const R = { steps: {}, observado: {}, consoleErrors: [], failed5xx: [] };
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
page.on("console", (m) => {
  if (m.type() === "error") {
    const t = m.text();
    if (!/favicon|React DevTools|manifest/i.test(t)) R.consoleErrors.push(t.slice(0, 160));
  }
});
page.on("response", (r) => {
  if (r.status() >= 500) R.failed5xx.push(r.status() + " " + r.url().slice(0, 90));
});
const step = async (n, fn) => {
  try {
    await fn();
    R.steps[n] = "PASS";
  } catch (e) {
    R.steps[n] = "FAIL: " + String(e).slice(0, 180);
  }
};

await step("login", async () => {
  await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  await page.fill("#login-email, input[type=email]", EMAIL);
  await page.fill("#login-password, input[type=password]", PW);
  await page
    .getByRole("button", { name: /entrar|acessar/i })
    .first()
    .click();
  await page.waitForTimeout(7000);
});

/** Abre comanda, lança um item avulso e fecha aplicando o código. */
async function comandaComCupom(codigo) {
  await page.goto(BASE + "/admin/comandas", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3500);

  await page
    .getByRole("button", { name: /nova comanda/i })
    .first()
    .click();
  await page.waitForTimeout(3000);

  await page.waitForSelector('input[placeholder="Item avulso (produto)"]', { timeout: 15000 });
  await page.fill('input[placeholder="Item avulso (produto)"]', "Item E2E cupom");
  await page.fill('input[placeholder="Preço R$"]', VALOR_ITEM);
  await page
    .getByRole("button", { name: /avulso/i })
    .first()
    .click();
  await page.waitForTimeout(3000);

  // forma de pagamento (Radix Select) — Dinheiro
  const selects = page.locator('button[role="combobox"]');
  await selects.nth(1).click();
  await page.waitForTimeout(700);
  await page
    .getByRole("option", { name: /dinheiro/i })
    .first()
    .click();
  await page.waitForTimeout(500);

  await page.fill('input[placeholder="Ex.: VOLTA10"]', codigo);
  await page.waitForTimeout(300);

  // O aviso do sonner some sozinho: observa antes de clicar.
  await page.evaluate(() => {
    const w = window;
    w.__avisos = [];
    const capturar = () =>
      document.querySelectorAll("[data-sonner-toast]").forEach((n) => {
        const t = n.innerText?.trim();
        if (t && !w.__avisos.includes(t)) w.__avisos.push(t);
      });
    capturar();
    w.__obs?.disconnect?.();
    w.__obs = new MutationObserver(capturar);
    w.__obs.observe(document.body, { childList: true, subtree: true });
  });

  await page.getByRole("button", { name: /fechar comanda/i }).click();
  await page.waitForTimeout(6000);
  return (await page.evaluate(() => window.__avisos ?? [])).join(" || ");
}

const REAL = (DESCONTO_ESPERADO / 100).toFixed(2).replace(".", ",");

await step("cupom_aplicado_na_primeira_comanda", async () => {
  const aviso = await comandaComCupom(CUPOM);
  R.observado.comanda1 = aviso.slice(0, 200);
  if (/sem desconto/i.test(aviso)) throw new Error("cupom recusado: " + aviso);
  if (!aviso.includes(REAL)) throw new Error(`desconto ${REAL} não apareceu em: ${aviso}`);
});

await step("segunda_comanda_consome_o_segundo_uso", async () => {
  const aviso = await comandaComCupom(CUPOM);
  R.observado.comanda2 = aviso.slice(0, 200);
  if (/sem desconto/i.test(aviso)) throw new Error("segundo uso recusado: " + aviso);
});

await step("terceira_comanda_recusa_por_limite_mas_fecha_a_venda", async () => {
  const aviso = await comandaComCupom(CUPOM);
  R.observado.comanda3 = aviso.slice(0, 200);
  if (!/sem desconto/i.test(aviso) || !/limite/i.test(aviso)) {
    throw new Error("limite de usos não foi respeitado: " + aviso);
  }
});

await step("codigo_inexistente_nao_derruba_o_fechamento", async () => {
  const aviso = await comandaComCupom("NAOEXISTE" + Date.now().toString().slice(-4));
  R.observado.comanda4 = aviso.slice(0, 200);
  if (!/sem desconto/i.test(aviso)) throw new Error("código inválido não avisou: " + aviso);
});

console.log(JSON.stringify(R, null, 1));
await browser.close();
