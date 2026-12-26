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
import { describe, expect, it } from "vitest";

import {
  caminhosVarridos,
  classificar,
  FORMAS,
  formaDaUrl,
  ISENTAS,
  listasDeCaminhos,
  PENDENTES,
  rotasDoApp,
  urlDaRota,
  urlsCobertas,
  type Rota,
} from "../support/rotas-do-app";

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

  it("duas páginas nunca têm a mesma forma de URL: o router só serve uma delas", () => {
    // o convite de reivindicação (/reivindicar/<token>) já caiu na rota do slug por isso
    const porForma = new Map<string, string[]>();
    for (const url of paginas) {
      const forma = formaDaUrl(url);
      porForma.set(forma, [...(porForma.get(forma) ?? []), url]);
    }
    const colisoes = [...porForma.values()].filter((urls) => urls.length > 1);
    expect(colisoes, "rotas de página com a mesma forma de URL: renomeie uma delas").toEqual([]);
    // a trava enxerga a colisão antiga
    expect(formaDaUrl("/reivindicar/$token")).toBe(formaDaUrl("/reivindicar/$slug"));
    expect(formaDaUrl("/a/$x")).not.toBe(formaDaUrl("/a/$"));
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
    // caminho com %-encoding (acento, espaço) é lido inteiro
    expect(acha('await page.goto("/buscar/sp/s%C3%A3o-paulo");')).toEqual([
      "/buscar/sp/s%C3%A3o-paulo",
    ]);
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
