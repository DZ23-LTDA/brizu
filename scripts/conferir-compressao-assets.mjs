// G6 item 9: conferência pós-build da compressão dos arquivos públicos.
//
// O vite.config.ts liga nitro.compressPublicAssets (gzip + brotli) por um cast
// estreito, porque o tipo de @lovable.dev/vite-tanstack-config não declara a
// chave. Se uma versão nova do wrapper parar de repassá-la ao Nitro, o build
// segue verde e o servidor volta a mandar o JS cru. Este script falha nesse caso
// e também quando um .br/.gz não descomprime para o arquivo atual (vazio,
// corrompido ou de outro build).
//
// Regra do Nitro: só arquivos de pelo menos 1 KB ganham .br/.gz.
// Uso (depois do build): node scripts/conferir-compressao-assets.mjs [pasta]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const MINIMO = 1024;
const pasta = resolve(process.argv[2] ?? ".output/public/assets");
const DESCOMPRIMIR = { ".br": brotliDecompressSync, ".gz": gunzipSync };

if (!existsSync(pasta)) {
  console.error(`[conferir-compressao] pasta não encontrada: ${pasta} (rode o build antes)`);
  process.exit(1);
}

const alvos = readdirSync(pasta).filter(
  (f) => /\.(?:js|css)$/.test(f) && statSync(join(pasta, f)).size >= MINIMO,
);
if (!alvos.some((f) => f.endsWith(".js"))) {
  console.error("[conferir-compressao] nenhum .js de 1 KB ou mais em", pasta);
  process.exit(1);
}

const problemas = [];
for (const f of alvos) {
  const original = readFileSync(join(pasta, f));
  for (const [ext, descomprimir] of Object.entries(DESCOMPRIMIR)) {
    const caminho = join(pasta, f + ext);
    if (!existsSync(caminho)) {
      problemas.push(`${f + ext}: não existe`);
      continue;
    }
    try {
      const volta = descomprimir(readFileSync(caminho));
      if (!volta.equals(original)) problemas.push(`${f + ext}: não descomprime para o ${f} atual`);
    } catch (erro) {
      problemas.push(`${f + ext}: inválido (${erro instanceof Error ? erro.message : erro})`);
    }
  }
}

if (problemas.length > 0) {
  console.error(
    `[conferir-compressao] ${problemas.length} problema(s) em ${alvos.length} arquivo(s) de 1 KB ou mais.`,
    "O nitro.compressPublicAssets do vite.config.ts deixou de chegar ao Nitro?",
  );
  console.error(problemas.slice(0, 10).join("\n"));
  process.exit(1);
}
console.log(`[conferir-compressao] ok: ${alvos.length} .js/.css com .br e .gz válidos`);
