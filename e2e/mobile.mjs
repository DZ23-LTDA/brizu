/**
 * Mobile: login + /admin/hoje em 3 larguras de celular, com checagem de
 * rolagem horizontal. Só lê; não escreve dados.
 *
 * Brizu (barber): E2E_BASE (padrão http://localhost:3100) + DONA_EMAIL/DONA_SENHA.
 * Beleza (beauty): só roda se E2E_BASE_BELEZA estiver definido, com
 * BELEZA_DONA_EMAIL/BELEZA_DONA_SENHA. Sem a variável, sai como PULADO.
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  talvezTexto,
  esperarRedeOciosa,
  textoDaPagina,
  ocultarSegredos,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;

const alvos = [];
const temBeleza = (process.env.E2E_BASE_BELEZA || "").trim() !== "";
if (temBeleza) {
  alvos.push({
    name: "beauty",
    base: obterBase({ variavel: "E2E_BASE_BELEZA", semPadrao: true }),
    cred: credenciais("DONA", { prefixo: "BELEZA_" }),
    dash: /HOJE|AGENDA|CAIXA|Agenda/i,
  });
}
alvos.push({
  name: "barber",
  base: obterBase(),
  cred: credenciais("DONA"),
  dash: /Hoje|Agenda|Painel|Faturamento/i,
});

const out = {};
if (!temBeleza) out.beauty = "PULADO (E2E_BASE_BELEZA não definido)";
for (const dev of [
  { w: 375, h: 812 },
  { w: 390, h: 844 },
  { w: 430, h: 932 },
]) {
  for (const b of alvos) {
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    const page = await (
      await browser.newContext({ viewport: { width: dev.w, height: dev.h }, isMobile: true })
    ).newPage();
    let ok = false,
      hscroll = false,
      err = "";
    try {
      await fazerLogin(page, b.base, b.cred);
      await page.goto(b.base + "/admin/hoje", { waitUntil: "domcontentloaded" });
      // Era 3,5 s fixos: agora espera o texto do painel aparecer (até 20 s) e a
      // rede assentar, para a medida de rolagem horizontal pegar o layout final.
      await talvezTexto(page, b.dash);
      await esperarRedeOciosa(page);
      const body = await textoDaPagina(page);
      ok = b.dash.test(body);
      hscroll = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
    } catch (e) {
      err = ocultarSegredos(String(e)).slice(0, 80);
    }
    out[`${b.name}_${dev.w}px`] = ok ? (hscroll ? "PASS(but H-SCROLL)" : "PASS") : "FAIL " + err;
    await browser.close();
  }
}
imprimirResultado(out, 2);
