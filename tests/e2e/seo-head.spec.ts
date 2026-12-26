import { readFileSync } from "node:fs";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { PLAN_TIERS, STRIPE_CATALOG } from "../../src/data/stripe-catalog";
import { MARCA } from "../../src/lib/infra/marca";
import {
  conferirIndexacao,
  conferirJsonLd,
  conferirMetadados,
  conferirUnicidade,
  type CabecaLida,
  type ContextoSeo,
  type PaginaLida,
} from "../support/regras-seo";

/**
 * D7 (encontrabilidade) no build servido: abre as 5 páginas públicas e lê o
 * <head> REAL, o HTML que o servidor manda (o que o buscador recebe), mais o DOM
 * depois da hidratação. Aplica as mesmas regras do teste unit
 * (tests/unit/seo-paginas-publicas.test.ts), do módulo comum
 * tests/support/regras-seo.ts. Aqui o que o unit só simulava vem do servidor:
 * a junção do head da raiz com o da rota, o robots.txt e o sitemap.xml
 * servidos (com as lojas do banco) e cada imagem e logo pedidos ao servidor.
 *
 * Roda no job com banco (scripts/e2e/agendamento-banco-local.sh, grupo 2 da
 * matriz): a empresa é a loja semeada em E2E_BOOK_SLUG.
 */
const LOJA = process.env["E2E_BOOK_SLUG"];

const CTX: ContextoSeo = {
  origem: MARCA.origem,
  precosDosPlanos: PLAN_TIERS.map((t) => STRIPE_CATALOG[t].prices.monthly.amountCents / 100),
};

type Lida = CabecaLida & { metasRepetidas: string[] };

/** Cabeça de um HTML, lida pelo DOMParser do navegador (o mesmo parser do buscador). */
async function lerCabeca(page: Page, html: string): Promise<Lida> {
  const crua = await page.evaluate((fonte) => {
    const doc = new DOMParser().parseFromString(fonte, "text/html");
    // title, meta e canonical só valem no <head>; fora dele viram problema
    const head = doc.head;
    const metas: Array<[string, string]> = [];
    for (const m of Array.from(head.querySelectorAll("meta"))) {
      const nome = m.getAttribute("name") ?? m.getAttribute("property");
      if (!nome) continue;
      const conteudo = m.getAttribute("content") ?? "";
      // theme-color vem em par, uma marca por tema, e a escolha da pessoa muda só o
      // media (src/lib/comum/tema-cor.ts). A identidade é a cor, como na hidratação
      // do React: cor repetida ou cor nova continua acusada; a troca de media não.
      metas.push([nome === "theme-color" ? `theme-color ${conteudo}` : nome, conteudo]);
    }
    const foraDoHead = Array.from(
      doc.body?.querySelectorAll('title, meta[name], meta[property], link[rel="canonical"]') ?? [],
    ).map((e) => e.outerHTML.slice(0, 80));
    return {
      titulos: Array.from(head.querySelectorAll("title")).map((t) => t.textContent ?? ""),
      metas,
      canonicos: Array.from(head.querySelectorAll('link[rel="canonical"]')).map(
        (l) => l.getAttribute("href") ?? "",
      ),
      // JSON-LD: o documento inteiro. Os scripts do head() das rotas o TanStack
      // Router renderiza no <body>, pelo <Scripts /> da raiz (getSsrBodyScriptParts),
      // e o Google lê JSON-LD em qualquer ponto da página.
      jsonLd: Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).map(
        (s) => s.textContent ?? "",
      ),
      foraDoHead,
    };
  }, html);
  const meta = new Map<string, string>();
  const metasRepetidas: string[] = [];
  for (const [chave, valor] of crua.metas) {
    // a mesma meta duas vezes deixa o buscador escolher: nunca deve acontecer
    if (meta.has(chave)) metasRepetidas.push(chave);
    else meta.set(chave, valor);
  }
  if (crua.titulos.length !== 1) metasRepetidas.push(`<title> x${crua.titulos.length}`);
  for (const e of crua.foraDoHead) metasRepetidas.push(`fora do <head>: ${e}`);
  return {
    titulo: crua.titulos[0],
    meta,
    canonicos: crua.canonicos,
    jsonLd: crua.jsonLd,
    metasRepetidas,
  };
}

/** JSON-LD comparável entre servidor e DOM (espaços e escapes não contam). */
function normalizar(cru: unknown): string {
  try {
    return JSON.stringify(JSON.parse(String(cru)));
  } catch {
    return `inválido: ${String(cru)}`;
  }
}

/** Caminho do site que tem de responder 200 com uma imagem. */
async function imagemServida(request: APIRequestContext, caminho: string): Promise<string[]> {
  const resposta = await request.get(caminho);
  const tipo = resposta.headers()["content-type"] ?? "";
  if (resposta.status() !== 200) return [`${caminho}: HTTP ${resposta.status()}`];
  if (!tipo.startsWith("image/")) return [`${caminho}: content-type ${tipo}`];
  return [];
}

test.describe("D7: head servido", () => {
  test.skip(!LOJA, "E2E_BOOK_SLUG não definida (precisa da loja semeada no banco)");

  test("head servido das páginas públicas: JSON-LD, title, description, canonical e og:*", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const definicoes: Array<Omit<PaginaLida, "cabeca">> = [
      { nome: "home", path: "/", canonical: "/", exigeIndex: true },
      { nome: "planos", path: "/planos", canonical: "/planos", exigeIndex: true },
      {
        nome: "funcionalidades",
        path: "/funcionalidades",
        canonical: "/funcionalidades",
        exigeIndex: true,
      },
      // /blog sem post semeado na qa/ também responde 200 com o Blog no JSON-LD;
      // o BlogPosting de um post é provado no unit (seo-paginas-publicas)
      { nome: "blog", path: "/blog", canonical: "/blog", exigeIndex: true },
      { nome: "contato", path: "/contato", canonical: "/contato", exigeIndex: true },
      // a loja semeada pode estar fora do índice: aí tem de estar fora do sitemap
      { nome: "loja", path: `/${LOJA}`, canonical: `/${LOJA}`, exigeIndex: false },
      {
        nome: "agendar",
        path: `/agendar/${LOJA}`,
        canonical: `/${LOJA}`,
        exigeIndex: false,
        foraDoSitemap: true,
      },
    ];

    const robots = await request.get("/robots.txt");
    expect(robots.status(), "robots.txt").toBe(200);
    const robotsTxt = await robots.text();
    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.status(), "sitemap.xml (503 = banco indisponível)").toBe(200);
    const locs = new Set(
      [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!.trim()),
    );

    const problemas: string[] = [];
    const paginas: PaginaLida[] = [];
    const hidratadas: PaginaLida[] = [];
    for (const def of definicoes) {
      await test.step(def.nome, async () => {
        const resposta = await request.get(def.path);
        if (resposta.status() !== 200) {
          problemas.push(`${def.nome}: HTTP ${resposta.status()}`);
          return;
        }
        // fora de brizu.com.br (o CI, um preview) o servidor manda noindex pelo
        // cabeçalho, e não por uma segunda meta robots (src/server.ts)
        const xRobots = resposta.headers()["x-robots-tag"] ?? null;
        const esperado =
          new URL(resposta.url()).hostname === new URL(MARCA.origem).hostname
            ? null
            : "noindex, nofollow";
        if (xRobots !== esperado)
          problemas.push(`${def.nome}: X-Robots-Tag ${xRobots} (esperado ${esperado})`);
        const lida = await lerCabeca(page, await resposta.text());
        problemas.push(...lida.metasRepetidas.map((m) => `${def.nome}: repetida no HTML: ${m}`));
        const pagina: PaginaLida = { ...def, cabeca: lida };
        paginas.push(pagina);

        const jsonLd = conferirJsonLd(pagina, CTX);
        const metadados = conferirMetadados(pagina, CTX);
        problemas.push(...jsonLd.problemas, ...metadados.problemas);
        for (const arquivo of new Set([...jsonLd.arquivos, ...metadados.arquivos]))
          problemas.push(
            ...(await imagemServida(request, arquivo)).map((p) => `${def.nome}: ${p}`),
          );
        problemas.push(
          ...conferirIndexacao(pagina, robotsTxt, locs.has(`${CTX.origem}${def.path}`)),
        );

        // depois da hidratação o React não pode duplicar nem trocar nada: o DOM
        // vivo passa pelas mesmas regras e tem de dizer o mesmo que o servidor
        await page.goto(def.path);
        // sinal observável de que o React hidratou: os elementos do <body> que ele
        // reivindica ganham a fibra do React (hydrateRoot). Sem ele em 15 s, falha;
        // depois, a rede parada (o que a hidratação pede já voltou).
        await page.waitForFunction(
          () =>
            Array.from(document.body.children).some((e) =>
              Object.keys(e).some((k) => k.startsWith("__reactFiber$")),
            ),
          undefined,
          { timeout: 15_000 },
        );
        await page.waitForLoadState("networkidle");
        const viva = await lerCabeca(page, await page.content());
        const hidratada: PaginaLida = { ...def, nome: `${def.nome} (hidratada)`, cabeca: viva };
        problemas.push(
          ...viva.metasRepetidas.map((m) => `${hidratada.nome}: repetida no DOM: ${m}`),
          ...conferirJsonLd(hidratada, CTX).problemas,
          ...conferirMetadados(hidratada, CTX).problemas,
          ...conferirIndexacao(hidratada, robotsTxt, locs.has(`${CTX.origem}${def.path}`)),
        );
        hidratadas.push(hidratada);
        // o código da CSP é a exceção: são duas respostas do servidor, e ele nunca pode se repetir
        const codigos = [lida.meta.get("csp-nonce"), viva.meta.get("csp-nonce")];
        if (!codigos[0] || !codigos[1] || codigos[0] === codigos[1])
          problemas.push(`${def.nome}: código da CSP ausente ou repetido entre duas respostas`);
        // toda outra meta (robots e description inclusive) igual à do servidor
        for (const chave of new Set([...lida.meta.keys(), ...viva.meta.keys()]))
          if (chave !== "csp-nonce" && lida.meta.get(chave) !== viva.meta.get(chave))
            problemas.push(
              `${def.nome}: meta ${chave} mudou na hidratação (${lida.meta.get(chave)} -> ${viva.meta.get(chave)})`,
            );
        if (viva.titulo !== lida.titulo)
          problemas.push(`${def.nome}: title mudou na hidratação (${viva.titulo})`);
        if (JSON.stringify(viva.canonicos) !== JSON.stringify(lida.canonicos))
          problemas.push(
            `${def.nome}: canonical mudou na hidratação (${viva.canonicos.join(", ")})`,
          );
        if (
          JSON.stringify(viva.jsonLd.map(normalizar)) !==
          JSON.stringify(lida.jsonLd.map(normalizar))
        )
          problemas.push(`${def.nome}: JSON-LD mudou na hidratação`);
      });
    }
    problemas.push(...conferirUnicidade(paginas), ...conferirUnicidade(hidratadas));
    expect(problemas).toEqual([]);
    // todas as páginas foram lidas (nenhuma saiu por HTTP diferente de 200)
    expect(paginas.map((p) => p.nome)).toEqual(definicoes.map((d) => d.nome));
  });
});

test("llms.txt e llms-full.txt servidos como texto, com o conteúdo de public/", async ({
  request,
}) => {
  const llms = await request.get("/llms.txt");
  expect(llms.status()).toBe(200);
  expect(llms.headers()["content-type"] ?? "").toMatch(/^text\/plain/);
  expect((await llms.text()).trim()).toBe(readFileSync("public/llms.txt", "utf8").trim());
  const completo = await request.get("/llms-full.txt");
  expect(completo.status()).toBe(200);
  expect(completo.headers()["content-type"] ?? "").toMatch(/^text\/plain/);
  expect(await completo.text()).toContain("# Brizu");
});
