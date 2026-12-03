/**
 * Estados de erro: sessão corrompida e carga offline não podem dar tela branca.
 * Só lê; não escreve dados. Papel: DONA (precisa de painel em /admin).
 * O login aceita o Brizu e o Beleza (seletores e botão genéricos em _ambiente.mjs).
 */
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  talvezCondicao,
  textoDaPagina,
  esperarRedeOciosa,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase();
const CRED = credenciais("DONA");
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await browser.newContext();
const page = await ctx.newPage();
// login first
await fazerLogin(page, BASE, CRED);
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
// Era 6 s fixos: agora espera até 20 s pelo MESMO critério que a checagem usa
// (tela com texto E: ir para /login ou mostrar texto de login/sessão). Se não
// acontecer, a checagem abaixo registra CHECK como antes.
await talvezCondicao(
  async () => {
    const t = await textoDaPagina(page);
    return (
      t.trim().length >= 20 &&
      (/\/login/.test(page.url()) || /entrar|login|sess|Acesse sua conta/i.test(t))
    );
  },
  { timeout: 20000, descricao: "redirecionar para login" },
);
let body = await textoDaPagina(page);
const white = (body || "").trim().length < 20;
R.CORRUPT_SESSION =
  !white && (/\/login/.test(page.url()) || /entrar|login|sess|Acesse sua conta/i.test(body))
    ? "PASS (graceful)"
    : "CHECK url=" + page.url() + " white=" + white;
// 2) OFFLINE during a data load -> error state with retry, not white screen
// O cenário 1 corrompeu a sessão: entra de novo para que a carga offline seja
// a do painel autenticado, e não a da tela de login.
await fazerLogin(page, BASE, CRED);
// Carrega a rota ONLINE primeiro e só então corta a rede e recarrega: assim a
// carga offline parte da própria rota (não de about:blank) e o texto de uma
// tela anterior não pode contar como "não ficou em branco".
await page.goto(BASE + "/admin/clientes", { waitUntil: "domcontentloaded" }).catch(() => {});
await esperarRedeOciosa(page);
// Diagnóstico: a rota em que a rede foi cortada (deve ser /admin/clientes).
R.offlineRota = new URL(page.url()).pathname;
// Marca o documento carregado online: se o reload offline falhar sem trocar o
// documento, a marca continua lá e o texto antigo NÃO pode virar PASS.
await page.evaluate(() => {
  window.__docOnline = true;
});
await ctx.setOffline(true);
await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
const docNovo = async () => {
  try {
    // Documento novo = a marca posta antes do reload sumiu.
    return (await page.evaluate(() => window.__docOnline === true)) === false;
  } catch {
    return false; // falha ao ler a marca = pior caso: documento antigo, nunca "novo"
  }
};
// Era 4 s fixos: espera até 10 s um documento NOVO com algum texto (o critério da checagem).
await talvezCondicao(
  async () =>
    (await docNovo()) &&
    ((await page.evaluate(() => document.body?.innerText || "").catch(() => "")) || "").trim()
      .length > 20,
  { timeout: 10000, descricao: "texto na tela offline" },
);
body = await page.evaluate(() => document.body.innerText).catch(() => "");
R.OFFLINE_LOAD = !(await docNovo())
  ? "CHECK (reload offline não trocou o documento)"
  : (body || "").trim().length > 20
    ? "PASS (no white screen)"
    : "CHECK (blank)";
await ctx.setOffline(false);
imprimirResultado(R, 2);
await browser.close();
