/**
 * Módulos do produto BELEZA (não do Brizu): cria um serviço e lê as telas.
 * E2E_BASE é obrigatório (instância do Beleza). Papel: DONA (salão existente).
 * ESCREVE: cria o serviço "Corte Feminino QA" a cada execução.
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  talvezTexto,
  esperarRedeOciosa,
  ocultarSegredos,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase({
  semPadrao: true,
  motivo: "Este roteiro é do produto Beleza, não do Brizu (localhost:3100).",
});
const CRED = credenciais("DONA");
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
    R.actions[n] = "FAIL: " + ocultarSegredos(String(e)).slice(0, 110);
  }
};
// login
await fazerLogin(page, BASE, CRED, {
  seletorEmail: "#login-email",
  seletorSenha: "#login-password",
  botao: /entrar no sistema/i,
});

await step("CREATE_SERVICE", async () => {
  await page.goto(BASE + "/admin/servicos", { waitUntil: "domcontentloaded" });
  // Era 3 s fixos: espera o botão existir.
  const novo = page.getByRole("button", { name: /novo serviço/i });
  await novo.waitFor({ state: "visible", timeout: 20000 });
  await novo.click();
  // Era 1 s: espera o formulário do serviço abrir.
  await page.locator("#svc-name").waitFor({ state: "visible", timeout: 10000 });
  await page.fill("#svc-name", "Corte Feminino QA");
  await page.fill("#svc-cat", "Cabelo");
  await page.fill("#svc-price", "90");
  await page.fill("#svc-dur", "45");
  await page.getByRole("button", { name: /^criar$/i }).click();
  // Era 3,5 s fixos: espera o serviço aparecer na lista.
  await talvezTexto(page, /Corte Feminino QA/);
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
    // Era 2,5 s fixos: espera o conteúdo esperado OU uma tela de erro, e a rede assentar.
    await talvezTexto(
      page,
      new RegExp(rx.source + "|Something went wrong|Erro inesperado|não encontrada|404", "i"),
    );
    await esperarRedeOciosa(page, { timeout: 5000 });
    if (resp && resp.status() >= 400) throw new Error("HTTP " + resp.status());
    const body = await page.evaluate(() => document.body.innerText);
    if (/Something went wrong|Erro inesperado|não encontrada|404/i.test(body))
      throw new Error("error/404 page");
    if (!rx.test(body)) throw new Error("expected content missing");
  });
}
imprimirResultado(R, 2);
await browser.close();
