#!/usr/bin/env node
/**
 * PWA-002 — publica o service worker no diretório que realmente é servido.
 *
 * O `vite-plugin-pwa` escreve `sw.js` e `workbox-*.js` no outDir do build de
 * cliente do Vite (`dist/`). O deploy, porém, serve o bundle montado pelo Nitro
 * (`.output/public/`). Resultado observado neste repositório: `.output/public/sw.js`
 * NÃO EXISTIA — `/sw.js` respondia 404, o registro falhava em silêncio e, com ele,
 * caíam o modo offline, a instalação como app e TODO o Web Push (o handler de push
 * é carregado pelo service worker que nunca chegava a instalar).
 *
 * Este passo copia os artefatos do Workbox para `.output/public/` e reescreve o
 * manifesto de precache com os assets que de fato foram publicados — o precache
 * gerado no `dist/` vinha com 1 entrada de 0 KiB, porque naquele momento os assets
 * ainda não estavam lá.
 *
 * Falha em erro: um build que não publica o SW não deve passar silenciosamente.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = process.cwd();
const distDir = resolve(root, "dist");
const publicDir = resolve(root, ".output", "public");

if (!existsSync(distDir)) {
  console.error("[pwa-postbuild] dist/ não existe — o build do vite-plugin-pwa não rodou.");
  process.exit(1);
}
if (!existsSync(publicDir)) {
  console.error("[pwa-postbuild] .output/public não existe — o build do Nitro não rodou.");
  process.exit(1);
}

/** Extensões que fazem sentido pré-cachear: shell estático, nunca HTML/API. */
const PRECACHE_EXT = new Set([
  ".js",
  ".css",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".ico",
]);

/**
 * Nunca pré-cachear: manifesto de rota, dados sensíveis, o próprio SW.
 *
 * Também ficam de fora as FOTOS de conteúdo das páginas (marketing, capturas,
 * texturas, imagens de produto): eram ~5 MB baixados em segundo plano na
 * primeira visita, inclusive no celular, e usam o cache HTTP normal.
 * `defaults/` CONTINUA no precache: são as imagens substitutas (logo, banner,
 * avatar, capa de blog) usadas quando falta foto, inclusive offline.
 */
const PRECACHE_DENY = [
  /^sw\.js$/,
  /^workbox-[^/]+\.js$/,
  /^_headers$/,
  /\.map$/,
  /^marketing\//,
  /^screenshots\//,
  /^images\//,
  /^textures\//,
  /^og\//,
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function revision(file) {
  return createHash("md5").update(readFileSync(file)).digest("hex").slice(0, 16);
}

const files = walk(publicDir)
  .map((f) => ({ full: f, rel: relative(publicDir, f).split("\\").join("/") }))
  .filter(({ rel }) => {
    const dot = rel.lastIndexOf(".");
    const ext = dot === -1 ? "" : rel.slice(dot).toLowerCase();
    if (!PRECACHE_EXT.has(ext)) return false;
    return !PRECACHE_DENY.some((re) => re.test(rel));
  });

const manifest = files.map(({ full, rel }) => ({ url: `/${rel}`, revision: revision(full) }));

// Copia os artefatos do Workbox
let copied = 0;
const publicados = [];
for (const entry of readdirSync(distDir)) {
  if (entry !== "sw.js" && !/^workbox-[\w-]+\.js$/.test(entry)) continue;
  const content = readFileSync(join(distDir, entry));
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(publicDir, entry), content);
  publicados.push(entry);
  copied += 1;
}

if (copied === 0) {
  console.error("[pwa-postbuild] nenhum artefato do Workbox encontrado em dist/.");
  process.exit(1);
}

// Reescreve a lista de precache dentro do sw.js publicado.
const swPath = join(publicDir, "sw.js");
let sw = readFileSync(swPath, "utf8");
const injected = JSON.stringify(manifest);
const before = sw;
sw = sw.replace(/precacheAndRoute\(\s*(\[[\s\S]*?\])\s*,?\s*\{/, `precacheAndRoute(${injected},{`);
if (sw === before) {
  sw = sw.replace(/precacheAndRoute\(\s*(\[[\s\S]*?\])\s*\)/, `precacheAndRoute(${injected})`);
}
if (sw === before) {
  console.error("[pwa-postbuild] não foi possível injetar o precache no sw.js publicado.");
  process.exit(1);
}
writeFileSync(swPath, sw);

/**
 * PWA-003 — registrar os artefatos no índice de assets do Nitro.
 *
 * Copiar o arquivo para `.output/public/` não basta: o preset `node-server`
 * embute, dentro de `.output/server/index.mjs`, um índice JSON dos arquivos
 * públicos, montado NO MOMENTO do build do Nitro — ou seja, ANTES deste script
 * rodar. Arquivo que chega depois não está no índice, e o servidor devolve 404
 * mesmo com o arquivo em disco.
 *
 * Medido no ensaio: `.output/public/sw.js` existia, e `GET /sw.js` respondia
 * 404 enquanto `/favicon.ico` respondia 200 — a diferença era exatamente a
 * presença no índice. Sem service worker não há Web Push nem instalação como
 * app, e a falha é silenciosa.
 *
 * O etag segue o formato do pacote `etag` (o mesmo que o Nitro usa):
 * `"<tamanho em hex>-<sha1 em base64, 27 chars>"`.
 */
const serverEntry = resolve(root, ".output", "server", "index.mjs");
if (existsSync(serverEntry)) {
  let server = readFileSync(serverEntry, "utf8");
  const ancora = '\t"/favicon.ico": {';
  if (!server.includes(ancora)) {
    console.error(
      "[pwa-postbuild] não encontrei o índice de assets do Nitro para registrar o sw.js.",
    );
    process.exit(1);
  }

  let registrados = 0;
  for (const entry of publicados) {
    const rota = `/${entry}`;
    if (server.includes(`"${rota}": {`)) continue;

    const conteudo = readFileSync(join(publicDir, entry));
    const hash = createHash("sha1").update(conteudo).digest("base64").substring(0, 27);
    const bloco =
      `\t"${rota}": {\n` +
      `\t\t"type": "text/javascript; charset=utf-8",\n` +
      `\t\t"etag": "\\"${conteudo.length.toString(16)}-${hash}\\"",\n` +
      `\t\t"mtime": "${new Date().toISOString()}",\n` +
      `\t\t"size": ${conteudo.length},\n` +
      `\t\t"path": "../public/${entry}"\n` +
      `\t},\n`;
    server = server.replace(ancora, bloco + ancora);
    registrados += 1;
  }

  if (registrados > 0) {
    writeFileSync(serverEntry, server);
  }
  console.log(`[pwa-postbuild] ${registrados} artefato(s) registrado(s) no índice do Nitro.`);
}

/*
 * O plugin de PWA gera um `manifest.webmanifest` com os PADRÕES DO TEMPLATE:
 * name "tanstack_start_ts", lang "en", cor do Vue e ZERO ícones. O HTML aponta
 * para o manifesto de verdade (manifest-site.json), então isso nunca chegou a um
 * usuário — mas o arquivo é servido publicamente e qualquer auditoria de PWA
 * que peça `/manifest.webmanifest` lê o nome do framework.
 *
 * Não basta sobrescrever o arquivo: o índice de assets do Nitro guarda o
 * `size` do build e TRUNCA a resposta nesse tamanho — devolvia 178 bytes de
 * JSON cortado ao meio, que o navegador rejeita inteiro. Por isso a ENTRADA
 * do índice é reconstruída, não remendada: o `etag` contém aspas escapadas e
 * qualquer regex ingênua sobre ele corrompe o `index.mjs` (o servidor nem sobe).
 */
{
  const realPath = join(publicDir, "manifest-site.json");
  const geradoPath = join(publicDir, "manifest.webmanifest");
  if (existsSync(realPath) && existsSync(geradoPath) && existsSync(serverEntry)) {
    const conteudo = readFileSync(realPath);
    writeFileSync(geradoPath, conteudo);

    let idx = readFileSync(serverEntry, "utf8");
    const marca = '\t"/manifest.webmanifest": {';
    const comeco = idx.indexOf(marca);
    if (comeco === -1) {
      console.warn(
        "[pwa-postbuild] entrada de manifest.webmanifest não achada no índice do Nitro.",
      );
    } else {
      const fimEntrada = idx.indexOf("\n\t},", comeco);
      const hash = createHash("sha1").update(conteudo).digest("base64").substring(0, 27);
      const bloco =
        `\t"/manifest.webmanifest": {\n` +
        `\t\t"type": "application/manifest+json",\n` +
        `\t\t"etag": "\\"${conteudo.length.toString(16)}-${hash}\\"",\n` +
        `\t\t"mtime": "${new Date().toISOString()}",\n` +
        `\t\t"size": ${conteudo.length},\n` +
        `\t\t"path": "../public/manifest.webmanifest"\n` +
        `\t}`;
      idx = idx.slice(0, comeco) + bloco + idx.slice(fimEntrada + 3);
      writeFileSync(serverEntry, idx);
      console.log(
        "[pwa-postbuild] manifest.webmanifest alinhado ao manifest-site.json (arquivo + índice).",
      );
    }
  }
}

const bytes = files.reduce((acc, f) => acc + statSync(f.full).size, 0);
console.log(
  `[pwa-postbuild] sw.js publicado em .output/public (${copied} artefato(s)); ` +
    `precache com ${manifest.length} arquivos (${(bytes / 1024).toFixed(0)} KiB).`,
);
