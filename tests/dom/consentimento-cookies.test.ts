import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  carregarGtm,
  desligarGtm,
  gravarConsentimento,
  gtmHabilitado,
  lerConsentimento,
  negarMedicao,
  paginaMedida,
} from "@/lib/conta/consentimento";

type Janela = Window & { dataLayer?: unknown[] };

beforeEach(() => {
  localStorage.clear();
  document.getElementById("brizu-gtm")?.remove();
  delete (window as Janela).dataLayer;
});

describe("consentimento de cookies e Google Tag Manager", () => {
  it("sem escolha: nada gravado", () => {
    expect(lerConsentimento()).toBeNull();
  });

  it("a escolha vence em 12 meses e muda de versão reabre o aviso", () => {
    gravarConsentimento("aceito");
    const umAno = 366 * 24 * 60 * 60 * 1000;
    expect(lerConsentimento(Date.now())).toBe("aceito");
    expect(lerConsentimento(Date.now() + umAno)).toBeNull();
    localStorage.setItem(
      "brizu-consentimento-v1",
      JSON.stringify({ valor: "aceito", versao: 0, em: Date.now() }),
    );
    expect(lerConsentimento()).toBeNull();
    // formato antigo (só o texto) não vale mais: pergunta de novo
    localStorage.setItem("brizu-consentimento-v1", "aceito");
    expect(lerConsentimento()).toBeNull();
  });

  it("o aviso nunca carrega o GTM na área logada", () => {
    const aviso = readFileSync("src/components/public/aviso-cookies.tsx", "utf8");
    expect(aviso).toContain('m.routeId.startsWith("/_authenticated")');
  });

  it("com o GTM carregado, navegação interna para página não medida recarrega antes de mudar a rota", () => {
    const aviso = readFileSync("src/components/public/aviso-cookies.tsx", "utf8");
    // vale para navigate (busca da home), não só para cliques em link
    // o predicado só decide; o efeito leva ao destino por carregamento completo
    expect(aviso).toMatch(/withResolver: true/);
    expect(aviso).toMatch(/shouldBlockFn: \(\{ next \}\) => \{[\s\S]*?return !paginaMedida\(/);
    expect(aviso).toMatch(
      /bloqueio\.status !== "blocked"[\s\S]*window\.location\.assign\(enderecoDe\(router\.options\.stringifySearch, bloqueio\.next\)\)/,
    );
    // se o carregamento completo falhar, o GTM é desligado antes de seguir
    expect(aviso).toMatch(/desligarGtm\(\);\s*bloqueio\.proceed\(\)/);
  });

  it("só mede nas páginas institucionais e sem dado pessoal no endereço", () => {
    expect(paginaMedida("/", "")).toBe(true);
    expect(paginaMedida("/planos", "?utm_source=insta")).toBe(true);
    expect(paginaMedida("/blog/como-agendar", "")).toBe(true);
    expect(paginaMedida("/buscar/sp/sao-paulo", "?categoria=unhas")).toBe(true);
    // TEC-10: texto livre digitado na busca nunca vai para o Analytics
    expect(paginaMedida("/buscar/sp/sao-paulo", "?q=unha")).toBe(false);
    expect(paginaMedida("/sou-cliente", "?q=Ana%2011999999999")).toBe(false);
    expect(paginaMedida("/sou-cliente", "?servico=corte")).toBe(false);
    expect(paginaMedida("/sou-cliente", "?cidade=Registro")).toBe(false);
    // nome permitido não basta: o valor também é conferido
    expect(paginaMedida("/", "?utm_source=insta&page=2&uf=SP")).toBe(true);
    expect(paginaMedida("/", "?utm_source=ana%40example.com")).toBe(false);
    expect(paginaMedida("/", "?utm_campaign=11999998888")).toBe(false);
    expect(paginaMedida("/planos", "?categoria=123.456.789-09")).toBe(false);
    expect(paginaMedida("/buscar/sp", "?uf=texto livre")).toBe(false);
    expect(paginaMedida("/blog", "?page=99999")).toBe(false);
    // documento e telefone COM máscara também ficam de fora, em qualquer utm_*
    expect(paginaMedida("/", "?utm_campaign=123.456.789-09")).toBe(false);
    expect(paginaMedida("/", "?utm_campaign=11%2099999-9999")).toBe(false);
    expect(paginaMedida("/", "?utm_content=11-99999-9999")).toBe(false);
    expect(paginaMedida("/", "?utm_term=12.345.678%2F0001-90")).toBe(false);
    expect(paginaMedida("/planos", "?categoria=123-456-789-01")).toBe(false);
    // campanha comum com poucos números continua medida
    expect(paginaMedida("/", "?utm_campaign=black-friday-2026")).toBe(true);
    // agendamento, convite, senha, checkout, painel: nunca
    expect(paginaMedida("/agendar/studio-x", "")).toBe(false);
    expect(paginaMedida("/reset-password", "")).toBe(false);
    expect(paginaMedida("/ativar/abc123", "")).toBe(false);
    expect(paginaMedida("/checkout", "")).toBe(false);
    expect(paginaMedida("/admin/agenda", "")).toBe(false);
    // página institucional com dado sensível no endereço: não mede
    expect(paginaMedida("/planos", "?token=abc")).toBe(false);
    expect(paginaMedida("/", "?email=ana@x.com")).toBe(false);
    // prefixo parecido não engana
    expect(paginaMedida("/blogueira-secreta", "")).toBe(false);
  });

  it("grava e lê a escolha", () => {
    gravarConsentimento("aceito");
    expect(lerConsentimento()).toBe("aceito");
    gravarConsentimento("recusado");
    expect(lerConsentimento()).toBe("recusado");
  });

  it("só mede no site oficial", () => {
    expect(gtmHabilitado("brizu.com.br", false, false)).toBe(true);
    expect(gtmHabilitado("www.brizu.com.br", false, false)).toBe(true);
    expect(gtmHabilitado("localhost", false, false)).toBe(false);
    expect(gtmHabilitado("brizu.com.br.golpe.com", false, false)).toBe(false);
  });

  it("modo de teste só vale em desenvolvimento E em localhost (nunca em build publicado)", () => {
    expect(gtmHabilitado("localhost", true, true)).toBe(true);
    // build publicado com a variável ligada: continua desligado
    expect(gtmHabilitado("localhost", false, true)).toBe(false);
    expect(gtmHabilitado("homolog.brizu.com.br", true, true)).toBe(false);
    expect(gtmHabilitado("preview.vercel.app", false, true)).toBe(false);
  });

  it("recusar depois de aceitar: nega no Google, apaga cookies de análise e recarrega", () => {
    document.cookie = "_ga=GA1.1.123; path=/";
    document.cookie = "_ga_ABC=GS1.1; path=/";
    document.cookie = "sessao=mantem; path=/";
    const tag = document.createElement("script");
    tag.id = "brizu-gtm";
    document.head.appendChild(tag);
    (window as Janela).dataLayer = [];
    let recarregou = false;
    expect(negarMedicao(() => (recarregou = true))).toBe(true);
    expect(recarregou).toBe(true);
    expect(document.cookie).not.toContain("_ga");
    expect(document.cookie).toContain("sessao=mantem");
    const ultimo = (window as Janela).dataLayer!.at(-1) as unknown[];
    expect(ultimo[0]).toBe("consent");
    expect(ultimo[2]).toMatchObject({ analytics_storage: "denied", ad_storage: "denied" });
  });

  it("fora do site oficial o GTM não carrega", () => {
    expect(carregarGtm()).toBe(false);
    expect(document.getElementById("brizu-gtm")).toBeNull();
  });

  it("data no futuro não vale (relógio adiantado ou valor mexido)", () => {
    localStorage.setItem(
      "brizu-consentimento-v1",
      JSON.stringify({ valor: "aceito", versao: 1, em: Date.now() + 10 * 365 * 24 * 3600 * 1000 }),
    );
    expect(lerConsentimento()).toBeNull();
  });

  it("entrar na área logada desliga o GTM SEM recarregar a página", () => {
    document.cookie = "_ga=GA1.1.1; path=/";
    const tag = document.createElement("script");
    tag.id = "brizu-gtm";
    document.head.appendChild(tag);
    (window as Janela).dataLayer = [];
    desligarGtm();
    expect(document.getElementById("brizu-gtm")).toBeNull();
    expect(document.cookie).not.toContain("_ga");
    const ultimo = (window as Janela).dataLayer!.at(-1) as unknown[];
    expect(ultimo[2]).toMatchObject({ analytics_storage: "denied" });
  });

  it("recusar sem GTM carregado não recarrega nem cria nada", () => {
    let recarregou = false;
    expect(negarMedicao(() => (recarregou = true))).toBe(false);
    expect(recarregou).toBe(false);
    expect((window as Janela).dataLayer).toBeUndefined();
  });

  it("o GTM só é carregado pelo aviso, depois do Aceitar (nunca direto no <head>)", () => {
    const raiz = readFileSync("src/routes/__root.tsx", "utf8");
    expect(raiz).not.toContain("googletagmanager.com/gtm.js");
    expect(raiz).toContain("<AvisoCookies />");
    const aviso = readFileSync("src/components/public/aviso-cookies.tsx", "utf8");
    expect(aviso).toContain('if (escolha === "aceito") carregarGtm();');
    expect(aviso).toContain('if (valor === "aceito") carregarGtm();');
  });

  it("a CSP libera os hosts do Google usados pelo GTM", () => {
    const srv = readFileSync("src/server.ts", "utf8");
    expect(srv).toContain("https://www.googletagmanager.com");
    expect(srv).toContain("https://*.google-analytics.com");
    // nada de liberar o domínio inteiro do Google
    const connect = srv.slice(srv.indexOf("connect-src"), srv.indexOf("manifest-src"));
    expect(connect).not.toContain("https://www.google.com ");
    expect(connect).not.toContain("https://www.google.com$");
  });
});
