/**
 * Jornada Brizu: conta nova cria a barbearia em /comecar, navega pelos módulos,
 * cria um serviço, recarrega, sai e entra de novo.
 * Papel: NOVA (conta sem loja). ESCREVE: cria loja e serviço — a conta deixa de
 * ser "nova" e o roteiro não pode ser repetido com ela sem limpar o banco.
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  talvezTexto,
  talvezUrl,
  talvezValor,
  esperarRedeOciosa,
  ocultarSegredos,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase();
const CRED = credenciais("NOVA");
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
    R.steps[n] = "FAIL: " + ocultarSegredos(String(e)).slice(0, 110);
  }
};
const login = () => fazerLogin(page, BASE, CRED);

await step("login", login);
await step("reach_onboarding_comecar", async () => {
  await page.goto(BASE + "/comecar", { waitUntil: "domcontentloaded" });
  // Era 3 s fixos: espera o formulário (ou o painel, se já houver loja) aparecer.
  await talvezTexto(
    page,
    /Crie sua barbearia|Nome da barbearia|Nome da empresa|Hoje|Agenda|sem acesso/i,
  );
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
  // Era 400 ms: o endereço da página (slug) é gerado a partir do nome; espera ele.
  await talvezValor(page, "[data-testid=comecar-slug], #comecar-slug", { timeout: 5000 });
  // CNPJ, endereço e WhatsApp ficam no bloco "Mais dados (opcional)" (G6, item 3)
  // abre pelo toque no resumo, como a pessoa faz no celular
  // (só clica se estiver fechado: o bloco abre sozinho quando um campo dele tem erro)
  if (!(await page.locator("[data-testid=comecar-mais-dados]").evaluate((d) => d.open))) {
    await page.locator("[data-testid=comecar-mais-dados] summary").click();
  }
  await page.locator("#comecar-cnpj").waitFor({ state: "visible", timeout: 10000 });
  await page.fill("[data-testid=comecar-telefone], #comecar-telefone", "61981005000");
  await page.locator("[data-testid=comecar-criar]").click();
  // Era 7 s fixos: espera sair de /comecar (loja criada).
  await talvezUrl(page, (u) => !/\/comecar\/?$/.test(u.pathname), { timeout: 30000 });
  await esperarRedeOciosa(page);
});
await step("dashboard_reached", async () => {
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  // Era 4 s fixos: espera texto de painel OU de "sem loja" (o que vier primeiro).
  await talvezTexto(
    page,
    /Hoje|Agenda|Painel|Dashboard|Faturamento|Crie sua barbearia|Sou cliente/i,
  );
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
    // Era 2,5 s fixos: espera o conteúdo esperado OU uma tela de erro aparecer.
    await talvezTexto(
      page,
      new RegExp(rx.source + "|Something went wrong|Erro inesperado|não encontrada", "i"),
    );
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
  // Era 6 s fixos de assentamento: a espera real é o trig.waitFor abaixo (até
  // 20 s) mais a rede ociosa aqui, para o clique não cair antes do Dialog existir.
  await esperarRedeOciosa(page);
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
  // Era 1,5 s: a espera pelo input do Dialog logo abaixo já cobre a montagem.
  await page.waitForSelector("[role=dialog] input[name=name]", { timeout: 20000 });
  await page.fill("input[name=name]", "Corte Masculino QA");
  await page.fill("input[name=category]", "Corte");
  await page.fill("input[name=price]", "50");
  await page.fill("input[name=duration_minutes]", "30");
  await page.getByRole("button", { name: /^salvar$/i }).click();
  // Era 3,5 s fixos: espera o serviço aparecer na lista.
  await talvezTexto(page, /Corte Masculino QA/);
  const body = await page.evaluate(() => document.body.innerText);
  if (!/Corte Masculino QA/.test(body)) throw new Error("service not listed after create");
});
await step("refresh_persists", async () => {
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  await page.reload({ waitUntil: "domcontentloaded" });
  // Era 4 s fixos: espera o texto do painel.
  await talvezTexto(page, /Hoje|Agenda|Painel|Faturamento/i);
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
  // Era 4 s fixos: espera cair em /login ou na raiz (fim da sessão).
  await talvezUrl(page, (u) => /^\/(login\/?)?$/.test(u.pathname), { timeout: 15000 });
});
await step("relogin_returns_to_tenant", async () => {
  await login();
  // now has 1 barber shop -> escolher-contexto single admin -> /admin, or straight through
  await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
  // Era 4 s fixos: espera texto de painel OU de "sem loja".
  await talvezTexto(page, /Hoje|Agenda|Painel|Faturamento|Crie sua barbearia/i);
  const body = await page.evaluate(() => document.body.innerText);
  if (/Crie sua barbearia/i.test(body)) throw new Error("lost tenant");
  if (!/Hoje|Agenda|Painel|Faturamento/i.test(body)) throw new Error("no dashboard after relogin");
});
R.finalUrl = page.url();
imprimirResultado(R, 2);
await browser.close();
