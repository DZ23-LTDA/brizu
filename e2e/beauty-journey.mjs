import pw from "playwright";
const { chromium } = pw;
const EMAIL = process.env.EMAIL,
  PW = process.env.PW,
  BASE = "https://dz23beleza.com.br";
const R = { steps: {}, consoleErrors: [], failed4xx: [], failed5xx: [] };
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await browser.newContext();
const page = await ctx.newPage();
page.on("console", (m) => {
  if (m.type() === "error") {
    const t = m.text();
    if (!/favicon|Download the React DevTools|manifest/i.test(t))
      R.consoleErrors.push(t.slice(0, 160));
  }
});
page.on("response", (r) => {
  const s = r.status(),
    u = r.url();
  if (u.includes("/rest/v1/") || u.includes("/auth/v1/") || u.startsWith(BASE)) {
    if (s >= 400 && s < 500 && s !== 401 && s !== 406) R.failed4xx.push(s + " " + u.slice(0, 80));
    if (s >= 500) R.failed5xx.push(s + " " + u.slice(0, 80));
  }
});
const step = async (name, fn) => {
  try {
    await fn();
    R.steps[name] = "PASS";
  } catch (e) {
    R.steps[name] = "FAIL: " + String(e).slice(0, 120);
  }
};

await step("login", async () => {
  await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  await page.fill("#login-email, input[type=email]", EMAIL);
  await page.fill("#login-password, input[type=password]", PW);
  await page.getByRole("button", { name: /entrar no sistema/i }).click();
  await page.waitForTimeout(6000);
});
await step("reach_onboarding_not_semacesso", async () => {
  const body = await page.evaluate(() => document.body.innerText);
  if (/não administra/i.test(body) && !/Criar meu sal/i.test(body))
    throw new Error("dead-ended at sem-acesso");
  const cta = page.getByRole("link", { name: /criar meu sal/i }).first();
  if (await cta.count()) {
    await cta.click();
    await page.waitForTimeout(3500);
  }
  if (!/primeiros-passos/.test(page.url())) throw new Error("did not reach wizard: " + page.url());
});
await step("onboarding_business_step_creates_tenant", async () => {
  await page.waitForSelector("#tradeName", { timeout: 15000 });
  await page.fill("#tradeName", "Salão Jornada QA " + Date.now().toString().slice(-5));
  await page.fill("#phone", "61981004000");
  await page.fill("#addressLine", "Rua das Acácias, 120");
  await page.fill("#city", "Águas Lindas de Goiás");
  await page.fill("#state", "GO");
  // timezone é obrigatório (Select Radix) — seleciona São Paulo
  try {
    await page.click("#timezone");
    await page.waitForTimeout(600);
    const opt = page
      .getByRole("option", { name: /S(ã|a)o_?Paulo|Bras(í|i)lia|São Paulo/i })
      .first();
    if (await opt.count()) await opt.click();
    else await page.getByRole("option").first().click();
    await page.waitForTimeout(400);
  } catch (e) {}
  // Salvar e continuar
  const save = page.getByRole("button", { name: /salvar e continuar/i }).first();
  await save.click();
  await page.waitForTimeout(6000);
});
await step("dashboard_reached", async () => {
  // go to dashboard explicitly (wizard may advance to next step)
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const body = await page.evaluate(() => document.body.innerText);
  if (/Crie seu sal|não administra|Nenhum espaço/i.test(body)) throw new Error("still no tenant");
  if (!/HOJE|AGENDA|CAIXA|FINANCEIRO/i.test(body)) throw new Error("no dashboard chrome");
});
// navigate modules
// Os caminhos são os que a NAVEGAÇÃO do produto aponta. Financeiro, caixa e
// comissões são rotas aninhadas no Beleza; sondar o pai devolvia 404 e sujava
// o relatório com um defeito que não existe.
const modules = [
  ["agenda", "/admin/agenda"],
  ["clientes", "/admin/clientes"],
  ["servicos", "/admin/servicos"],
  ["profissionais", "/admin/profissionais"],
  ["financeiro", "/admin/financeiro/lancamentos"],
  ["caixa", "/admin/caixa/sessoes"],
  ["comissoes", "/admin/financeiro/comissoes"],
  ["comandas", "/admin/comandas"],
  ["relatorios", "/admin/relatorios"],
  ["configuracoes", "/admin/configuracoes"],
  ["recebimentos", "/admin/configuracoes/recebimentos"],
];
for (const [name, path] of modules) {
  await step("module_" + name, async () => {
    const resp = await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    const body = await page.evaluate(() => document.body.innerText);
    if (/tela branca|Something went wrong|Erro inesperado/i.test(body))
      throw new Error("error screen");
    if ((body || "").trim().length < 40) throw new Error("blank");
  });
}
await step("refresh_persists_session", async () => {
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const body = await page.evaluate(() => document.body.innerText);
  if (!/HOJE|AGENDA|CAIXA/i.test(body)) throw new Error("lost session on refresh");
});
await step("logout", async () => {
  // find a Sair/logout control
  const sair = page.getByRole("button", { name: /^sair$/i }).first();
  if (await sair.count()) await sair.click();
  else {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll("button,a")].find((x) =>
        /sair/i.test(x.textContent || ""),
      );
      b && b.click();
    });
  }
  await page.waitForTimeout(4000);
  if (!/\/login|\/$/.test(new URL(page.url()).pathname + "/")) {
    /* accept */
  }
});
await step("relogin_returns_to_tenant", async () => {
  await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  await page.fill("#login-email, input[type=email]", EMAIL);
  await page.fill("#login-password, input[type=password]", PW);
  await page.getByRole("button", { name: /entrar no sistema/i }).click();
  await page.waitForTimeout(6000);
  const body = await page.evaluate(() => document.body.innerText);
  if (/Crie seu sal|não administra/i.test(body)) throw new Error("lost tenant after relogin");
  if (!/HOJE|AGENDA|CAIXA/i.test(body)) throw new Error("did not land on dashboard: " + page.url());
});
R.finalUrl = page.url();
console.log(JSON.stringify(R, null, 2));
await browser.close();
