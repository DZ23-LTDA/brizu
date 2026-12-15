#!/usr/bin/env node
/**
 * Avisa o IndexNow (Bing e parceiros) de que as páginas públicas mudaram.
 *
 *   PUBLIC_SITE_URL=https://brizu.com.br INDEXNOW_KEY=<chave> node scripts/indexnow-enviar.mjs            # envia tudo do sitemap
 *   PUBLIC_SITE_URL=https://brizu.com.br INDEXNOW_KEY=<chave> node scripts/indexnow-enviar.mjs --teste    # só mostra o que enviaria
 *   PUBLIC_SITE_URL=https://brizu.com.br INDEXNOW_KEY=<chave> node scripts/indexnow-enviar.mjs https://brizu.com.br/minha-loja
 *
 * Pré-requisito: o site publicado responde a mesma chave em
 * /.well-known/indexnow.txt (src/routes/[.]well-known/indexnow[.]txt.ts).
 * Lê as URLs do sitemap público (também índice de sitemaps), manda em lotes de
 * até 10.000 (limite do protocolo) e só aceita URLs do próprio site.
 */
// Mesma origem do app (src/lib/conteudo/seo.ts: PUBLIC_SITE_URL, depois SITE_ORIGIN).
// Sem nenhuma das duas, não adivinha: aborta (evita avisar o domínio errado).
const ORIGEM = (process.env.PUBLIC_SITE_URL || process.env.SITE_ORIGIN || "").trim();
if (!ORIGEM) {
  console.error(
    "Defina PUBLIC_SITE_URL (ou SITE_ORIGIN) com a origem do site, ex.: https://brizu.com.br",
  );
  process.exit(2);
}
let origemUrl;
try {
  origemUrl = new URL(ORIGEM);
} catch {
  console.error(`PUBLIC_SITE_URL/SITE_ORIGIN inválida: ${ORIGEM}`);
  process.exit(2);
}
const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(origemUrl.hostname);
if (origemUrl.protocol !== "https:" && !LOCAL) {
  console.error("A origem precisa ser https (http só para teste em localhost).");
  process.exit(2);
}
const SITE = origemUrl.origin;
const CHAVE = (process.env.INDEXNOW_KEY || "").trim();
const teste = process.argv.includes("--teste");
const urlsDiretas = process.argv.slice(2).filter((a) => a.startsWith("http"));
const PROFUNDIDADE_MAXIMA = 3;

if (!/^[A-Za-z0-9-]{8,128}$/.test(CHAVE)) {
  console.error(
    "INDEXNOW_KEY ausente ou fora do formato (8 a 128 caracteres: letras, números e -).",
  );
  process.exit(2);
}
const host = origemUrl.host;
const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Caractere de uma entidade numérica; inválida fica como está (a URL é descartada depois). */
function codigo(n, original) {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : original;
}

/**
 * Só segue sitemaps do PRÓPRIO site (http/https, mesmo host, sem usuário/senha):
 * um <loc> externo ou de rede interna num índice não vira requisição.
 */
function doProprioSite(endereco) {
  try {
    const u = new URL(endereco);
    return u.protocol === origemUrl.protocol && u.host === host && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Sitemaps já lidos (um índice que se repete não vira laço de requisições). */
const visitados = new Set();

/** Texto de <loc>: tira CDATA e decodifica as entidades XML (&amp; etc.). */
function decodificar(texto) {
  return texto
    .trim()
    .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => codigo(parseInt(h, 16), m))
    .replace(/&#(\d+);/g, (m, d) => codigo(Number(d), m))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/** Lê o sitemap; se for índice (<sitemapindex>), desce nos filhos (até 3 níveis). */
async function urlsDoSitemap(endereco = `${SITE}/sitemap.xml`, nivel = 0) {
  if (!doProprioSite(endereco)) throw new Error(`sitemap fora do site, não baixado: ${endereco}`);
  if (visitados.has(endereco)) return [];
  visitados.add(endereco);
  const r = await fetch(endereco, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  if (!r.ok) throw new Error(`${endereco} respondeu ${r.status}`);
  const xml = await r.text();
  const locs = [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)].map((m) => decodificar(m[1]));
  if (/<sitemapindex[\s>]/.test(xml)) {
    if (nivel >= PROFUNDIDADE_MAXIMA)
      throw new Error(`índice de sitemaps profundo demais: ${endereco}`);
    const paginas = [];
    for (const filho of locs) paginas.push(...(await urlsDoSitemap(filho, nivel + 1)));
    return paginas;
  }
  return locs;
}

async function principal() {
  const todas = urlsDiretas.length ? urlsDiretas : await urlsDoSitemap();
  // mesma checagem dos sitemaps: protocolo do site, mesmo host, sem usuário/senha
  const unicas = [...new Set(todas)];
  const doSite = unicas.filter(doProprioSite);
  const recusadas = unicas.length - doSite.length;
  if (recusadas > 0)
    console.warn(
      `${recusadas} URL(s) recusada(s): fora do site, outro protocolo ou com usuário/senha`,
    );
  console.log(`${doSite.length} URL(s) de ${host}`);
  if (!doSite.length) {
    console.error("Nenhuma URL do site para enviar: confira o sitemap.");
    return 4;
  }
  if (teste) {
    console.log(doSite.slice(0, 20).join("\n"));
    return 0;
  }

  const keyLocation = `${SITE}/.well-known/indexnow.txt`;
  const conferida = await fetch(keyLocation, {
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  if (!conferida.ok || (await conferida.text()).trim() !== CHAVE) {
    console.error(
      `${keyLocation} não devolve a mesma chave: publique INDEXNOW_KEY no servidor antes.`,
    );
    return 3;
  }

  let codigo = 0;
  for (let i = 0; i < doSite.length; i += 10_000) {
    const lote = doSite.slice(i, i + 10_000);
    const numero = i / 10_000 + 1;
    let status = 0;
    try {
      // 429 = muitas chamadas: espera e tenta de novo (até 3 vezes)
      for (let tentativa = 0; tentativa < 4; tentativa++) {
        const r = await fetch("https://api.indexnow.org/indexnow", {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({ host, key: CHAVE, keyLocation, urlList: lote }),
          signal: AbortSignal.timeout(30_000),
        });
        status = r.status;
        if (status !== 429 || tentativa === 3) break;
        await espera(30_000 * 2 ** tentativa);
      }
    } catch (erro) {
      console.error(
        `lote ${numero}: falha de rede (${erro instanceof Error ? erro.message : "erro"})`,
      );
      codigo = 1;
      continue;
    }
    // 200 e 202 = aceito; 403 = chave não confere; 422 = URL de outro site; 429 = muitas chamadas
    console.log(`lote ${numero}: ${lote.length} URL(s) → HTTP ${status}`);
    if (status !== 200 && status !== 202) codigo = 1;
  }
  return codigo;
}

principal()
  .then((codigo) => process.exit(codigo))
  .catch((erro) => {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exit(1);
  });
