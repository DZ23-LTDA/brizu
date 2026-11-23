import pw from "playwright";
const { chromium } = pw;
const out = {};
for (const dev of [
  { w: 375, h: 812 },
  { w: 390, h: 844 },
  { w: 430, h: 932 },
]) {
  for (const b of [
    // Credenciais por ambiente: as contas fixas antigas não existem mais e o suite
    // acusava FAIL em tudo por erro de harness, não do produto.
    {
      name: "beauty",
      base: "https://dz23beleza.com.br",
      email: process.env.BEAUTY_EMAIL,
      pw: process.env.BEAUTY_PW,
      btn: /entrar/i,
      dash: /HOJE|AGENDA|CAIXA|Agenda/i,
    },
    {
      name: "barber",
      base: "https://www.dz23barber.com.br",
      email: process.env.BARBER_EMAIL,
      pw: process.env.BARBER_PW,
      btn: /entrar/i,
      dash: /Hoje|Agenda|Painel|Faturamento/i,
    },
  ]) {
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    const page = await (
      await browser.newContext({ viewport: { width: dev.w, height: dev.h }, isMobile: true })
    ).newPage();
    let ok = false,
      hscroll = false,
      err = "";
    try {
      await page.goto(b.base + "/login", { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1200);
      await page.fill("input[type=email]", b.email);
      await page.fill("input[type=password]", b.pw);
      const btn = page.getByRole("button", { name: b.btn }).first();
      if (await btn.count()) await btn.click();
      else await page.locator("button[type=submit]").first().click();
      await page.waitForTimeout(6000);
      await page.goto(b.base + "/admin/hoje", { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(3500);
      const body = await page.evaluate(() => document.body.innerText);
      ok = b.dash.test(body);
      hscroll = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
    } catch (e) {
      err = String(e).slice(0, 80);
    }
    out[`${b.name}_${dev.w}px`] = ok ? (hscroll ? "PASS(but H-SCROLL)" : "PASS") : "FAIL " + err;
    await browser.close();
  }
}
console.log(JSON.stringify(out, null, 2));
