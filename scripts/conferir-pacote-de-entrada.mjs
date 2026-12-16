#!/usr/bin/env node
/**
 * Confere, no build de produção, que o código tirado do pacote de entrada continua
 * fora dele (fatias 2 e 3 do G0 do CPU da hidratação do /agendar). O pacote de entrada é
 * o script de módulo da raiz, lido do manifesto do TanStack Start, mais tudo o que
 * ele importa de forma estática: é o que toda página baixa antes de ficar clicável.
 *
 * Cada marca é um texto que só existe num módulo: se aparecer no pacote de entrada,
 * aquele módulo voltou para lá. Uso: node scripts/conferir-pacote-de-entrada.mjs [.output]
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

export const MARCAS = [
  {
    texto: "Abrindo seu horário",
    origem: "página do /horario (components/horario/pagina-do-horario.tsx)",
  },
  // o PostShell do blog levava o cabeçalho e o rodapé públicos para a entrada
  {
    texto: "Dados isolados por empresa",
    origem: "rodapé público (components/public/public-footer.tsx)",
  },
  {
    texto: "data-sonner-toaster",
    origem:
      "pacote sonner dos avisos (importado por lib/aviso.ts e components/avisos-sob-demanda.tsx)",
  },
];

/**
 * O script de módulo da raiz, lido do próprio manifesto que o servidor usa para
 * montar o HTML: tsrStartManifest().routes.__root__.scripts[].attrs.src.
 */
export async function acharEntrada(pastaDoBuild) {
  const servidor = join(pastaDoBuild, "server");
  const manifesto = readdirSync(servidor).find((f) =>
    /^_tanstack-start-manifest_v.*\.mjs$/.test(f),
  );
  if (!manifesto) throw new Error(`manifesto do TanStack Start não encontrado em ${servidor}`);
  const modulo = await import(pathToFileURL(join(servidor, manifesto)).href);
  const raiz = modulo.tsrStartManifest?.()?.routes?.__root__;
  // só o script de módulo: um script clássico na raiz (ex.: medição) não é a entrada
  const src = (raiz?.scripts ?? [])
    .filter((s) => s?.attrs?.type === "module")
    .map((s) => s.attrs.src)
    .find((x) => typeof x === "string" && /^\/assets\/[^/]+\.js$/.test(x));
  if (!src) throw new Error(`script de módulo da rota raiz não encontrado em ${manifesto}`);
  return src.slice("/assets/".length);
}

/** O pedaço de entrada e tudo o que ele importa de forma estática (import() fica de fora). */
export function fechoEstatico(pastaDosAssets, entrada) {
  const visto = new Set();
  const fila = [entrada];
  while (fila.length) {
    const arquivo = fila.pop();
    if (visto.has(arquivo)) continue;
    visto.add(arquivo);
    const codigo = readFileSync(join(pastaDosAssets, arquivo), "utf8");
    for (const m of codigo.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g))
      fila.push(m[1]);
  }
  return [...visto];
}

/** Texto do pedaço com escapes \uXXXX e \xNN desfeitos (o minificador pode escapar acentos). */
function textoLegivel(codigo) {
  return codigo
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

export async function conferir(pastaDoBuild) {
  const assets = join(pastaDoBuild, "public", "assets");
  const entrada = await acharEntrada(pastaDoBuild);
  const pedacos = fechoEstatico(assets, entrada);
  const problemas = [];
  let bytes = 0;
  // cada marca tem de existir em algum pedaço do build: marca que sumiu (texto
  // mudado, nome trocado pelo minificador) faria a conferência passar calada
  const todos = readdirSync(assets).filter((f) => f.endsWith(".js"));
  const textos = new Map(
    todos.map((f) => [f, textoLegivel(readFileSync(join(assets, f), "utf8"))]),
  );
  for (const marca of MARCAS)
    if (![...textos.values()].some((t) => t.includes(marca.texto)))
      problemas.push(
        `marca de ${marca.origem} não está em pedaço nenhum do build: atualize a marca`,
      );
  for (const arquivo of pedacos) {
    const codigo = readFileSync(join(assets, arquivo));
    bytes += gzipSync(codigo).length;
    const texto = textos.get(arquivo) ?? textoLegivel(codigo.toString("utf8"));
    for (const marca of MARCAS)
      if (texto.includes(marca.texto))
        problemas.push(`${marca.origem} voltou ao pacote de entrada (em ${arquivo})`);
  }
  return {
    entrada,
    pedacos: pedacos.length,
    kbComprimidos: Math.round(bytes / 102.4) / 10,
    problemas,
  };
}

// executado direto (não importado): compara caminhos reais, que valem com link
// simbólico, /tmp → /private/tmp e barras do Windows
const executadoDireto = (() => {
  try {
    return (
      Boolean(process.argv[1]) &&
      pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
    );
  } catch {
    return false;
  }
})();

if (executadoDireto) {
  const pasta = process.argv[2] ?? ".output";
  if (!statSync(pasta, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`::error::build não encontrado em ${pasta}`);
    process.exit(1);
  }
  const r = await conferir(pasta);
  console.log(
    `pacote de entrada: ${r.entrada} + ${r.pedacos - 1} pedaços, ${r.kbComprimidos} KB gzip`,
  );
  for (const p of r.problemas) console.error(`::error::${p}`);
  process.exit(r.problemas.length ? 1 : 0);
}
