import pw from "playwright";
const { chromium } = pw;
const BASE = "https://dz23beleza.com.br";
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await browser.newContext();
const page = await ctx.newPage();
// login first
await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.fill("#login-email", "qa-beauty-journey@dz23.test");
await page.fill("#login-password", "Qa!Journey2026#b");
await page.getByRole("button", { name: /entrar no sistema/i }).click();
await page.waitForTimeout(5000);
// 1) CORRUPT token -> navigate to admin -> expect redirect to /login, NOT white screen
await page.evaluate(() => {
  for (const k of Object.keys(localStorage)) {
    if (/auth|supabase|sb-/i.test(k)) {
      try {
        localStorage.setItem(k, "corrupted-token");
      } catch (e) {}
    }
  }
});
await page.goto(BASE + "/admin/hoje", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(6000);
let body = await page.evaluate(() => document.body.innerText);
const white = (body || "").trim().length < 20;
R.CORRUPT_SESSION =
  !white && (/\/login/.test(page.url()) || /entrar|login|sess|Acesse sua conta/i.test(body))
    ? "PASS (graceful)"
    : "CHECK url=" + page.url() + " white=" + white;
// 2) OFFLINE during a data load -> error state with retry, not white screen
await ctx.setOffline(true);
await page.goto(BASE + "/admin/clientes", { waitUntil: "domcontentloaded" }).catch(() => {});
await page.waitForTimeout(4000);
body = await page.evaluate(() => document.body.innerText).catch(() => "");
R.OFFLINE_LOAD = (body || "").trim().length > 20 ? "PASS (no white screen)" : "CHECK (blank)";
await ctx.setOffline(false);
console.log(JSON.stringify(R, null, 2));
await browser.close();
