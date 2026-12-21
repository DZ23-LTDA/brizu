/**
 * O levantamento das rotas do app (src/routes) e dos caminhos que os specs do e2e abrem, usado
 * pela trava estática (tests/unit/cobertura-axe-rotas.test.ts) e pela prova em tempo de execução
 * (tests/unit/cobertura-axe-registro.test.ts). Só arquivos: sem navegador e sem banco.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** páginas reais que ainda não passam pelo axe, e a fatia que as cobre (PLANO da dimensão 6) */
export const PENDENTES: Record<string, string> = {
  // fatia 3a: públicas que leem dado (estado vazio ou de token inválido primeiro; o válido, na fatia 5)
  "/blog": "fatia 3a: lista do blog (a fixture de post vem na fatia 5)",
  "/blog/$slug": "fatia 3a: post inexistente; o post semeado vem na fatia 5",
  "/buscar/$uf/$cidade": "fatia 3a: busca por cidade e UF da semente (Brasília, DF)",
  "/sou-cliente/$cidade": "fatia 3a: busca do cliente por cidade",
  "/sou-cliente/uf/$uf": "fatia 3a: busca do cliente por UF",
  "/checkout": "fatia 3a: checkout com a Stripe simulada",
  "/agendamento/pagamento": "fatia 3a: pagamento do agendamento, sem token e com token inválido",
  "/checkin/$token": "fatia 3a: check-in com token inválido; o válido, na fatia 5",
  "/reivindicar/$token": "fatia 3a: reivindicação com token inválido",
  // fatia 3b: telas logadas que faltam
  "/configurar": "fatia 3b: onboarding da loja (dona de teste)",
  "/conta/excluir": "fatia 3b: exclusão de conta (só abre a tela; não exclui)",
  "/escolher-contexto": "fatia 3b: escolha de loja da conta",
  "/app/pagamento/sucesso": "fatia 3b: retorno do pagamento, cliente comum",
  "/admin/blog": "fatia 3b: administração do blog (dona de teste)",
  "/admin/pedidos-lgpd": "fatia 3b: pedidos LGPD do painel (dona de teste)",
  "/admin/checkin-qr/$appointmentId": "fatia 3b: QR de check-in de um agendamento da semente",
  // Em breve hoje (I1/F2): o spec cresce junto quando as telas internas reabrirem
  "/admin/sofia/$threadId": "fatia 3b: tela 'Em breve' da conversa da Sofia, como está hoje",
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
