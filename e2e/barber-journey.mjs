import pw from "playwright";
const { chromium } = pw;
const EMAIL = process.env.EMAIL,
  PW = process.env.PW,
  BASE = "https://www.dz23barber.com.br";
const R = { steps: {}, consoleErrors: [], failed4xx: [], failed5xx: [] };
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
    R.steps[n] = "PASS";
  } catch (e) {
    R.steps[n] = "FAIL: " + String(e).slice(0, 110);
  }
};
const login = async () => {
  await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  await page.fill("input[type=email]", EMAIL);
  await page.fill("input[type=password]", PW);
  await page.locator("button[type=submit]").first().click();
  await page.waitForTimeout(6000);
};

await step("login", login);
await step("reach_onboarding_comecar", async () => {
  await page.goto(BASE + "/comecar", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const body = await page.evaluate(() => document.body.innerText);
  if (!/Crie sua barbearia|Nome da barbearia/i.test(body)) {
    // maybe already redirected to /admin (has shop) — fail only if dead-end
    if (/não|sem acesso/i.test(body)) throw new Error("dead-end: " + page.url());
  }
});
await step("onboarding_creates_barbershop", async () => {
  await page.waitForSelector("[data-testid=comecar-nome], #comecar-nome", { timeout: 15000 });
  await page.fill(
    "[data-testid=comecar-nome], #comecar-nome",
    "Barbearia Jornada QA " + Date.now().toString().slice(-5),
  );
  await page.waitForTimeout(400);
  await page.fill("[data-testid=comecar-telefone], #comecar-telefone", "61981005000");
  await page.locator("[data-testid=comecar-criar]").click();
  await page.waitForTimeout(7000);
});
await step("dashboard_reached", async () => {
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const body = await page.evaluate(() => document.body.innerText);
  if (/Crie sua barbearia|Sou cliente/i.test(body)) throw new Error("no tenant");
  if (!/Hoje|Agenda|Painel|Dashboard|Faturamento/i.test(body))
    throw new Error("no dashboard chrome");
});
const mods = [
  ["agenda", "/admin/agenda", /agenda|hoje|dia/i],
  ["clientes", "/admin/clientes", /cliente|buscar|novo/i],
  ["servicos", "/admin/servicos", /serviço|novo|corte/i],
  ["profissionais", "/admin/profissionais", /profissional|equipe|novo/i],
  ["financeiro", "/admin/financeiro", /financeiro|receita|despesa|saldo/i],
  ["caixa", "/admin/caixa", /caixa|sess|abrir/i],
  ["comissoes", "/admin/comissoes", /comiss/i],
  ["relatorios", "/admin/relatorios", /relat|receita|desempenho/i],
  ["comandas", "/admin/comandas", /comanda|aberta|nova/i],
  ["configuracoes", "/admin/configuracoes", /config|salão|barbearia|geral/i],
];
for (const [name, path, rx] of mods) {
  await step("module_" + name, async () => {
    const resp = await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    if (resp && resp.status() >= 400) throw new Error("HTTP " + resp.status());
    const body = await page.evaluate(() => document.body.innerText);
    if (/Something went wrong|Erro inesperado|não encontrada/i.test(body))
      throw new Error("error page");
    if (!rx.test(body)) throw new Error("content missing");
  });
}
await step("CREATE_SERVICE", async () => {
  // 6s, não 3s: numa loja RECÉM-CRIADA a tela ainda está buscando quando os 3s
  // acabam, e o clique cai antes do Dialog existir. Medido: com 6s de
  // assentamento e 4s depois do clique, o dialog e o input[name=name] estão lá.
  // É a terceira vez que este passo acusa o produto por tempo de teste.
  await page.goto(BASE + "/admin/servicos", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  // O gatilho real é o botão "Novo" (não "Novo serviço"), e o Dialog do Radix
  // leva mais de 1s para montar. A versão antiga clicava no primeiro <button>
  // da página (um item de menu) e depois acusava o produto de estar quebrado.
  // Regex ESTRITO: "^novo$" casa só o gatilho do Dialog. A versão larga
  // ("adicionar|criar") pegava outro botão da página com `.first()` e o teste
  // acusava o produto de não abrir o formulário. Medido: com este seletor o
  // dialog abre e `[role=dialog] input[name=name]` existe.
  const trig = page.getByRole("button", { name: /^novo$/i }).first();
  // A página precisa assentar antes do clique: numa loja recém-criada o botão só
  // aparece depois do primeiro fetch. Sem esta espera o teste acusava o produto.
  await trig.waitFor({ state: "visible", timeout: 20000 });
  await trig.click();
  await page.waitForTimeout(1500);
  await page.waitForSelector("[role=dialog] input[name=name]", { timeout: 20000 });
  await page.fill("input[name=name]", "Corte Masculino QA");
  await page.fill("input[name=category]", "Corte");
  await page.fill("input[name=price]", "50");
  await page.fill("input[name=duration_minutes]", "30");
  await page.getByRole("button", { name: /^salvar$/i }).click();
  await page.waitForTimeout(3500);
  const body = await page.evaluate(() => document.body.innerText);
  if (!/Corte Masculino QA/.test(body)) throw new Error("service not listed after create");
});
await step("refresh_persists", async () => {
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const body = await page.evaluate(() => document.body.innerText);
  if (!/Hoje|Agenda|Painel|Faturamento/i.test(body)) throw new Error("lost session");
});
await step("logout", async () => {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button,a")].find((x) =>
      /^sair$/i.test((x.textContent || "").trim()),
    );
    b && b.click();
  });
  await page.waitForTimeout(4000);
});
await step("relogin_returns_to_tenant", async () => {
  await login();
  // now has 1 barber shop -> escolher-contexto single admin -> /admin, or straight through
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const body = await page.evaluate(() => document.body.innerText);
  if (/Crie sua barbearia/i.test(body)) throw new Error("lost tenant");
  if (!/Hoje|Agenda|Painel|Faturamento/i.test(body)) throw new Error("no dashboard after relogin");
});
R.finalUrl = page.url();
console.log(JSON.stringify(R, null, 2));
await browser.close();
