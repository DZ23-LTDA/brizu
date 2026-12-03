/**
 * E2E — cupom aplicado numa comanda REAL do Brizu.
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
 * um usuário dono (papel DONA). ESCREVE: abre e fecha 4 comandas, lança no
 * caixa e consome os 2 usos do cupom — sem recriar o cupom, a 2ª execução
 * falha. BASE e credenciais vêm de _ambiente.mjs (trava de produção lá).
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  talvezTexto,
  talvezValor,
  talvezCondicao,
  ocultarSegredos,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase();
const CRED = credenciais("DONA");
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
    R.steps[n] = "FAIL: " + ocultarSegredos(String(e)).slice(0, 180);
  }
};

await step("login", async () => {
  await fazerLogin(page, BASE, CRED);
});

/** Abre comanda, lança um item avulso e fecha aplicando o código. */
async function comandaComCupom(codigo) {
  await page.goto(BASE + "/admin/comandas", { waitUntil: "domcontentloaded" });
  // Era 3,5 s fixos: espera o botão existir.
  const nova = page.getByRole("button", { name: /nova comanda/i }).first();
  await nova.waitFor({ state: "visible", timeout: 20000 });
  await nova.click();

  await page.waitForSelector('input[placeholder="Item avulso (produto)"]', { timeout: 15000 });
  await page.fill('input[placeholder="Item avulso (produto)"]', "Item E2E cupom");
  await page.fill('input[placeholder="Preço R$"]', VALOR_ITEM);
  await page
    .getByRole("button", { name: /avulso/i })
    .first()
    .click();
  // Era 3 s fixos: espera o item lançado aparecer na comanda.
  await talvezTexto(page, /Item E2E cupom/, { timeout: 15000 });

  // forma de pagamento (Radix Select) — Dinheiro
  const selects = page.locator('button[role="combobox"]');
  await selects.nth(1).click();
  // Era 700 ms: espera a opção abrir.
  const dinheiro = page.getByRole("option", { name: /dinheiro/i }).first();
  await dinheiro.waitFor({ state: "visible", timeout: 10000 });
  await dinheiro.click();
  // Era 500 ms: espera a lista do Select fechar.
  await page
    .getByRole("listbox")
    .first()
    .waitFor({ state: "hidden", timeout: 5000 })
    .catch(() => {});

  await page.fill('input[placeholder="Ex.: VOLTA10"]', codigo);
  // Era 300 ms: confirma que o campo ficou com o código.
  await talvezValor(page, 'input[placeholder="Ex.: VOLTA10"]', { valor: codigo, timeout: 5000 });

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

  // Avisos já capturados antes do clique (ex.: do item avulso) não contam.
  const avisosAntes = await page.evaluate(() => (window.__avisos ?? []).length);
  await page.getByRole("button", { name: /fechar comanda/i }).click();
  // Era 6 s fixos: o fechamento emite UM aviso (sucesso, aviso "sem desconto"
  // ou erro). Espera até 20 s um aviso NOVO do FECHAMENTO (textos de
  // comandas.tsx), não um aviso atrasado do lançamento do item.
  await talvezCondicao(
    () =>
      page.evaluate(
        (n) =>
          (window.__avisos ?? [])
            .slice(n)
            .some((t) => /comanda|desconto|selecione|adicione|não foi possível/i.test(t)),
        avisosAntes,
      ),
    {
      timeout: 20000,
      descricao: "aviso do fechamento da comanda",
    },
  );
  // Só os avisos surgidos depois do clique — o mesmo conjunto que a espera usou.
  return (await page.evaluate((n) => (window.__avisos ?? []).slice(n), avisosAntes)).join(" || ");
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

imprimirResultado(R, 1);
await browser.close();
