import pw from "playwright";
const { chromium } = pw;
const EMAIL = process.env.EMAIL,
  PW = process.env.PW,
  BASE = "https://dz23beleza.com.br";
const R = { actions: {}, consoleErrors: [], failed4xx: [], failed5xx: [] };
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
page.on("console", (m) => {
  if (m.type() === "error") {
    const t = m.text();
    if (!/favicon|DevTools|manifest|404/i.test(t)) R.consoleErrors.push(t.slice(0, 140));
  }
});
page.on("response", (r) => {
  const s = r.status(),
    u = r.url();
  if (u.includes("/rest/v1/") || u.startsWith(BASE)) {
    if (s >= 400 && s < 500 && ![401, 406, 409].includes(s))
      R.failed4xx.push(s + " " + u.slice(0, 70).replace(BASE, ""));
    if (s >= 500) R.failed5xx.push(s + " " + u.slice(0, 70));
  }
});
const step = async (n, f) => {
  try {
    await f();
    R.actions[n] = "PASS";
  } catch (e) {
    R.actions[n] = "FAIL: " + String(e).slice(0, 110);
  }
};
// login
await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.fill("#login-email", EMAIL);
await page.fill("#login-password", PW);
await page.getByRole("button", { name: /entrar no sistema/i }).click();
await page.waitForTimeout(6000);

await step("CREATE_SERVICE", async () => {
  await page.goto(BASE + "/admin/servicos", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: /novo serviço/i }).click();
  await page.waitForTimeout(1000);
  await page.fill("#svc-name", "Corte Feminino QA");
  await page.fill("#svc-cat", "Cabelo");
  await page.fill("#svc-price", "90");
  await page.fill("#svc-dur", "45");
  await page.getByRole("button", { name: /^criar$/i }).click();
  await page.waitForTimeout(3500);
  const body = await page.evaluate(() => document.body.innerText);
  if (!/Corte Feminino QA/.test(body)) throw new Error("service not in list after create");
});
// correct-path read modules
const mods = [
  ["agenda", "/admin/agenda", /agenda|hoje|semana|dia/i],
  ["clientes", "/admin/clientes", /cliente|buscar|novo/i],
  ["profissionais", "/admin/profissionais", /profissional|equipe|adicionar|novo/i],
  ["lancamentos", "/admin/financeiro/lancamentos", /lançamento|receita|despesa|financeiro/i],
  ["comissoes", "/admin/financeiro/comissoes", /comiss/i],
  ["caixa", "/admin/caixa/sessoes", /caixa|sess|abrir/i],
  ["relatorios", "/admin/relatorios", /relat|receita|desempenho/i],
  ["recebimentos", "/admin/configuracoes/recebimentos", /receb|stripe|pagament|conta/i],
];
for (const [name, path, rx] of mods) {
  await step("READ_" + name, async () => {
    const resp = await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    if (resp && resp.status() >= 400) throw new Error("HTTP " + resp.status());
    const body = await page.evaluate(() => document.body.innerText);
    if (/Something went wrong|Erro inesperado|não encontrada|404/i.test(body))
      throw new Error("error/404 page");
    if (!rx.test(body)) throw new Error("expected content missing");
  });
}
console.log(JSON.stringify(R, null, 2));
await browser.close();
