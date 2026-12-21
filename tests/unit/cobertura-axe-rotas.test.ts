/**
 * Dimensão 6 (acessibilidade): TODA página do app passa pelo axe (WCAG 2.2 AA) no e2e, ou está
 * numa lista de exceções com o motivo. Rota nova sem cobertura reprova aqui, em vez de ninguém
 * notar. É um teste de arquivos (sem navegador, sem banco): cruza as rotas de src/routes com os
 * caminhos citados nos specs do e2e que chamam `conferirAxe`.
 *
 * Duas listas, e nenhuma delas cresce em silêncio:
 *  - PENDENTES: páginas reais ainda sem varredura, com a fatia da frente de acessibilidade que as
 *    fecha. Quando uma passa a ser coberta, este teste exige TIRÁ-LA da lista (a lista só encolhe);
 *  - ISENTAS: sem tela própria para varrer (redirecionam), com o motivo.
 * Rota de layout (renderiza <Outlet />) só deixa de ser página quando há um filho "index" ou outro
 * arquivo da mesma URL sem <Outlet />; um layout que também mostra tela própria (como
 * /admin/financeiro) conta como página.
 *
 * O que vale como "varrido" não é qualquer texto do spec: só o caminho que o spec usa para ir à tela
 * (`caminho: "/x"`, `carregarTela(page, "/x"`, `abrirTela(page, "/x"`, `page.goto("/x"`) e as listas
 * de caminhos puros (`["/x", "/y"]`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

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

type Rota = { url: string; arquivo: string; pagina: boolean };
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
function regexDe(url: string): RegExp {
  const corpo = url
    .split("/")
    .map((s) =>
      s === "$" ? ".+" : s.startsWith("$") ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("/");
  return new RegExp(`^${corpo}$`);
}

const quantosParametros = (url: string) => url.split("/").filter((s) => s.startsWith("$")).length;

const CAMINHO = String.raw`(\/[A-Za-z0-9_\-/.\${}]*)(?:[?#][^"'\x60]*)?`;
const ASPAS = String.raw`["'\x60]`;
// onde o spec diz "esta é a tela que eu abro": a propriedade `caminho`, o 2º argumento de
// carregarTela/abrirTela, o 1º de goto e a constante só de caminho
const FORMAS = [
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
function listasDeCaminhos(codigo: string): string[] {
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

describe("cobertura de acessibilidade (axe) por rota", () => {
  const rotas = rotasDoApp();
  const paginas = [...new Set(rotas.filter((r) => r.pagina).map((r) => r.url))].sort();
  const cobertas = urlsCobertas(rotas, caminhosVarridos());

  it("o levantamento acha as páginas conhecidas (a trava não pode ficar cega)", () => {
    expect(paginas.length).toBeGreaterThan(80);
    for (const url of [
      "/",
      "/login",
      "/planos",
      "/admin/agenda",
      "/app/perfil",
      "/platform/users",
    ]) {
      expect(paginas, url).toContain(url);
    }
    // layout que também mostra tela própria é página (financeiro); o puro, com filho "index", não
    expect(paginas).toContain("/admin/financeiro");
    expect(paginas).not.toContain("/buscar");
  });

  it("toda página passa pelo axe, ou está em PENDENTES ou ISENTAS com o motivo", () => {
    const sem = paginas.filter((u) => !cobertas.has(u) && !(u in PENDENTES) && !(u in ISENTAS));
    expect(
      sem,
      "página sem varredura de acessibilidade: cubra no e2e (conferirAxe) ou justifique em PENDENTES/ISENTAS",
    ).toEqual([]);
  });

  it("PENDENTES só encolhe: o que já é coberto sai da lista", () => {
    const jaCobertas = Object.keys(PENDENTES).filter((u) => cobertas.has(u));
    expect(jaCobertas, "já coberta pelo axe: tire de PENDENTES").toEqual([]);
  });

  it("as listas só citam páginas que existem, com motivo escrito", () => {
    for (const [lista, nome] of [
      [PENDENTES, "PENDENTES"],
      [ISENTAS, "ISENTAS"],
    ] as const) {
      for (const [url, motivo] of Object.entries(lista)) {
        expect(paginas.includes(url) || rotas.some((r) => r.url === url), `${nome}: ${url}`).toBe(
          true,
        );
        expect(motivo.trim().length, `${nome}: ${url} sem motivo`).toBeGreaterThan(8);
      }
    }
    const nas2 = Object.keys(PENDENTES).filter((u) => u in ISENTAS);
    expect(nas2, "na duas listas").toEqual([]);
  });

  it("layout com tela própria é página; layout com filho index não é", () => {
    const r = classificar([
      { url: "/admin/financeiro", arquivo: "financeiro.tsx", comTela: true, layout: true },
      { url: "/buscar", arquivo: "buscar.tsx", comTela: true, layout: true },
      { url: "/buscar", arquivo: "buscar.index.tsx", comTela: false, layout: false },
      { url: "/planos", arquivo: "planos.tsx", comTela: true, layout: false },
      { url: "/vai", arquivo: "vai.tsx", comTela: false, layout: false },
    ]);
    const paginas = r.filter((x) => x.pagina).map((x) => x.url);
    expect(paginas.sort()).toEqual(["/admin/financeiro", "/planos"]);
  });

  it("só o caminho que o spec abre conta: noise de URL, request e seletor não cobre rota", () => {
    // forma por forma, sobre texto sintético (a função de arquivo usa as mesmas expressões)
    const acha = (codigo: string) =>
      FORMAS.flatMap((f) => [...codigo.matchAll(f)].map((m) => m[1]));
    expect(acha('{ caminho: "/planos", titulo: /x/ }')).toEqual(["/planos"]);
    expect(acha('await carregarTela(page, "/app/perfil", /^Perfil$/, tema);')).toEqual([
      "/app/perfil",
    ]);
    expect(acha('await page.goto("/buscar?x=1#topo");')).toEqual(["/buscar"]);
    expect(acha('const SOFIA_IMPACTO = "/admin/sofia-impacto";')).toEqual(["/admin/sofia-impacto"]);
    expect(acha('await expect(page).toHaveURL(new RegExp("/admin"));')).toEqual([]);
    expect(acha('const res = await request.get("/admin/financeiro");')).toEqual([]);
    expect(acha('r.url().includes("/login")')).toEqual([]);
    expect(
      listasDeCaminhos(
        'const T = ["/a", "/b/c"]; const U = ["/so-um"]; const V = ["/x", "texto"];',
      ),
    ).toEqual(["/a", "/b/c"]);
  });

  it("rota splat casa vários níveis; o `$param` comum, um nível só", () => {
    const lista: Rota[] = [
      { url: "/docs/$", arquivo: "a", pagina: true },
      { url: "/ativar/$token", arquivo: "b", pagina: true },
    ];
    expect([...urlsCobertas(lista, ["/docs/a/b/c"])]).toEqual(["/docs/$"]);
    expect(urlsCobertas(lista, ["/ativar/a/b"]).size).toBe(0);
  });

  it("a ferramenta de casamento: parâmetro, estático antes do dinâmico, layout fora", () => {
    const lista: Rota[] = [
      { url: "/$slug", arquivo: "a", pagina: true },
      { url: "/planos", arquivo: "b", pagina: true },
      { url: "/ativar/$token", arquivo: "c", pagina: true },
      { url: "/blog/$slug", arquivo: "d", pagina: true },
    ];
    const c = urlsCobertas(lista, ["/planos", "/ativar/convite-que-nao-existe", "/loja-x"]);
    expect([...c].sort()).toEqual(["/$slug", "/ativar/$token", "/planos"]);
    // "/planos" é a estática, não a "/$slug"
    expect(urlsCobertas(lista, ["/planos"]).has("/$slug")).toBe(false);
    expect(urlDaRota("_authenticated/admin/sofia.$threadId.tsx")).toBe("/admin/sofia/$threadId");
    expect(urlDaRota("sitemap[.]xml.ts")).toBeNull();
    expect(urlDaRota("api/public/x.ts")).toBeNull();
    expect(urlDaRota("blog.index.tsx")).toBe("/blog");
  });
});
