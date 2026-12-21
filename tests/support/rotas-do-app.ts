/**
 * O levantamento das rotas do app (src/routes) e dos caminhos que os specs do e2e abrem, usado
 * pela trava estática (tests/unit/cobertura-axe-rotas.test.ts) e pela prova em tempo de execução
 * (tests/unit/cobertura-axe-registro.test.ts). Só arquivos: sem navegador e sem banco.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** páginas reais que ainda não passam pelo axe, e a fatia que as cobre (PLANO da dimensão 6) */
export const PENDENTES: Record<string, string> = {
  // fatia 3b: o que sobrou das telas logadas
  "/admin/blog":
    "só o super_admin abre (PLATFORM_ONLY_PATHS em rbac-matrix.ts); o e2e da plataforma ainda não tem o teste dele",
  "/escolher-contexto":
    "só abre para quem tem 2 ou mais contextos (com um só a tela pula): a semente não tem; fatia 5",
};

/** sem tela própria: redirecionam ou só repassam; a tela de destino é varrida onde está */
export const ISENTAS: Record<string, string> = {
  "/admin/sofia": "rota de compatibilidade: leva ao /admin/atendimento, que tem varredura",
};

const RAIZ = "src/routes";
const SPECS = "tests/e2e";

function arquivos(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(dir, e.name).replaceAll("\\", "/");
    if (e.isDirectory()) return arquivos(caminho);
    return /\.(tsx?|ts)$/.test(e.name) ? [caminho] : [];
  });
}

/** o caminho de URL de um arquivo de rota, ou null quando não é rota de página */
export function urlDaRota(relativo: string): string | null {
  // api, webhook e arquivos de texto/mapa (sitemap[.]xml, llms-full[.]txt) não são página
  if (/^(api|webhook)\//.test(relativo) || relativo.includes("[.]")) return null;
  if (relativo === "__root.tsx" || relativo === "routeTree.gen.ts") return null;
  const segmentos = relativo
    .replace(/\.(tsx|ts)$/, "")
    .split("/")
    .flatMap((s) => s.split("."))
    .filter((s) => s !== "index" && s !== "route" && !s.startsWith("_"));
  return `/${segmentos.join("/")}`;
}

export type Rota = { url: string; arquivo: string; pagina: boolean };
type Arquivo = { url: string; arquivo: string; comTela: boolean; layout: boolean };

/** página = alguma tela própria; layout só vale como página quando não há arquivo "folha" na URL */
export function classificar(arquivos: Arquivo[]): Rota[] {
  const folha = new Set(arquivos.filter((a) => !a.layout).map((a) => a.url));
  return arquivos.map((a) => ({
    url: a.url,
    arquivo: a.arquivo,
    pagina: a.comTela && (a.layout ? !folha.has(a.url) : true),
  }));
}

export function rotasDoApp(raiz = RAIZ): Rota[] {
  const lista: Arquivo[] = [];
  for (const arquivo of arquivos(raiz)) {
    const relativo = arquivo.slice(raiz.length + 1);
    const url = urlDaRota(relativo);
    if (url === null) continue;
    const codigo = readFileSync(arquivo, "utf8");
    // layout: renderiza <Outlet />. Sem component/lazy: redireciona ou é só manipulador
    lista.push({
      url,
      arquivo,
      layout: /<Outlet\b/.test(codigo),
      comTela: /\b(component|lazy)\s*[:=]/.test(codigo),
    });
  }
  return classificar(lista);
}

/** `/ativar/$token` -> regex que aceita um caminho concreto no lugar de cada `$param` */
export function regexDe(url: string): RegExp {
  const corpo = url
    .split("/")
    .map((s) =>
      s === "$" ? ".+" : s.startsWith("$") ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("/");
  return new RegExp(`^${corpo}$`);
}

export const quantosParametros = (url: string) =>
  url.split("/").filter((s) => s.startsWith("$")).length;

const CAMINHO = String.raw`(\/[A-Za-z0-9_\-/.%\${}]*)(?:[?#][^"'\x60]*)?`;
const ASPAS = String.raw`["'\x60]`;
// onde o spec diz "esta é a tela que eu abro": a propriedade `caminho`, o 2º argumento de
// carregarTela/abrirTela, o 1º de goto e a constante só de caminho
export const FORMAS = [
  new RegExp(String.raw`\bcaminho\s*:\s*${ASPAS}${CAMINHO}${ASPAS}`, "g"),
  new RegExp(
    String.raw`\b(?:carregarTela|abrirTela)\(\s*\w+\s*,\s*${ASPAS}${CAMINHO}${ASPAS}`,
    "g",
  ),
  new RegExp(String.raw`\.goto\(\s*${ASPAS}${CAMINHO}${ASPAS}`, "g"),
  // constante só de caminho, em MAIÚSCULAS: const SOFIA_IMPACTO = "/admin/sofia-impacto";
  new RegExp(String.raw`\bconst\s+[A-Z][A-Z0-9_]*\s*=\s*${ASPAS}${CAMINHO}${ASPAS}`, "g"),
];

/** listas só de caminhos: `["/a", "/b"]` (ao menos dois, nada mais dentro) */
export function listasDeCaminhos(codigo: string): string[] {
  const achados: string[] = [];
  for (const m of codigo.matchAll(/\[([^\][]*)\]/g)) {
    const itens = (m[1] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const ok =
      itens.length >= 2 && itens.every((s) => new RegExp(`^${ASPAS}${CAMINHO}${ASPAS}$`).test(s));
    if (ok) for (const s of itens) achados.push(s.slice(1, -1));
  }
  return achados;
}

/** os caminhos que os specs com conferirAxe abrem para varrer; `${...}` vira um segmento qualquer */
export function caminhosVarridos(dir = SPECS): string[] {
  const achados = new Set<string>();
  const guarda = (bruto: string) =>
    achados.add(bruto.replace(/[?#].*$/, "").replace(/\$\{[^}]*\}/g, "x"));
  for (const arquivo of arquivos(dir)) {
    if (!arquivo.endsWith(".spec.ts")) continue;
    const codigo = readFileSync(arquivo, "utf8");
    if (!/\bconferirAxe\s*\(/.test(codigo)) continue;
    for (const forma of FORMAS) for (const m of codigo.matchAll(forma)) guarda(m[1] ?? "");
    for (const c of listasDeCaminhos(codigo)) guarda(c);
  }
  return [...achados];
}

let literais: Set<string> | undefined;
/** os segmentos FIXOS das rotas do app (os que não são `$param`): nomes de rota, nunca credencial */
function literaisDasRotas(): Set<string> {
  literais ??= new Set(
    rotasDoApp()
      .flatMap((r) => r.url.split("/"))
      .filter((s) => s !== "" && !s.startsWith("$")),
  );
  return literais;
}

/**
 * O caminho que vai ao registro de rotas (artefato público do CI) sem credencial: um segmento de 20
 * caracteres ou mais de letras, números, `_` e `-` (token, uuid, hash) vira `x`, EXCETO os segmentos
 * fixos das rotas do app (como `remocoes-do-catalogo`, 20 caracteres: qa/ 51028480515, que sumiu do
 * registro). Quem decide é a tabela de rotas, não o formato do texto: um token só de letras também
 * é anonimizado. O casamento com `$param` continua valendo com `x`.
 */
export const anonimizarCaminho = (pathname: string, fixos: Set<string> = literaisDasRotas()) =>
  pathname
    .split("/")
    .map((s) => (/^[A-Za-z0-9_-]{20,}$/.test(s) && !fixos.has(s) ? "x" : s))
    .join("/");

/**
 * A forma da URL sem o nome dos parâmetros: `/reivindicar/$slug` e `/reivindicar/$token` têm a
 * mesma forma, e o router só serve uma das duas. `$` sozinho (splat) é outra forma.
 */
export const formaDaUrl = (url: string) =>
  url
    .split("/")
    .map((s) => (s.startsWith("$") && s !== "$" ? "$:" : s))
    .join("/");

/** a rota mais específica (menos parâmetros) que casa com UM caminho concreto, ou null */
export function donaDoCaminho(rotas: Rota[], caminho: string): string | null {
  const ordenadas = [...new Set(rotas.map((r) => r.url))].sort(
    (a, b) => quantosParametros(a) - quantosParametros(b) || a.localeCompare(b),
  );
  return ordenadas.find((u) => regexDe(u).test(caminho)) ?? null;
}

/** a rota mais específica (menos parâmetros) que casa com cada caminho concreto */
export function urlsCobertas(rotas: Rota[], caminhos: string[]): Set<string> {
  const ordenadas = [...new Set(rotas.map((r) => r.url))].sort(
    (a, b) => quantosParametros(a) - quantosParametros(b) || a.localeCompare(b),
  );
  const cobertas = new Set<string>();
  for (const caminho of caminhos) {
    const dona = ordenadas.find((u) => regexDe(u).test(caminho));
    if (dona) cobertas.add(dona);
  }
  return cobertas;
}
