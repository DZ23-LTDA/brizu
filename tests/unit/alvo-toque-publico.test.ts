import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ALVO_TOQUE, ALVO_TOQUE_RELATIVO } from "@/lib/ui/alvo-toque";
import { buttonVariants } from "@/components/ui/button-variants";

/*
 * ALVO DE TOQUE DE 44 PX NAS PÁGINAS PÚBLICAS (fase 2.4 do plano, commit 3782b5a).
 *
 * Em tela de toque (`any-pointer: coarse`, que inclui notebook com tela de
 * toque) todo controle das páginas públicas tem pelo menos 44 × 44 px; com
 * mouse nada muda. A medição na tela foi feita com Playwright; este teste
 * trava as classes na fonte para uma edição futura não desfazer o alvo sem
 * ninguém perceber (o servidor de desenvolvimento nem sempre recarrega).
 */

const RAIZ = join(__dirname, "..", "..");
const fonte = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");

describe("alvo de toque nas páginas públicas", () => {
  it("a variante any-pointer-coarse é emitida no CSS pelo Tailwind instalado", async () => {
    // compila de verdade, com o compilador do pacote instalado (não a versão
    // declarada): a classe tem de virar regra dentro de @media (any-pointer: coarse)
    const { compile } = await import("tailwindcss");
    const compilador = await compile("@theme { --spacing: 0.25rem; }\n@tailwind utilities;");
    // um candidato só: tudo o que sair é dele (seletor, media query e largura
    // pertencem à mesma regra). A integração com o build real foi conferida no
    // CSS de produção (.output/public/assets/styles-*.css, commit 3782b5a).
    // tira só o aviso de licença e o bloco de tema (:root), que não dependem da
    // classe; o que sobra tem de ser EXATAMENTE a regra do candidato
    const css = compilador
      .build(["any-pointer-coarse:min-w-11"])
      .replace(/\/\*![\s\S]*?\*\//, "")
      .replace(/:root, :host \{[^{}]*\}/, "")
      .replace(/\s+/g, " ")
      .trim();
    const formas = [
      // media aninhada na regra (como o Tailwind 4.2 emite)
      ".any-pointer-coarse\\:min-w-11 { @media (any-pointer: coarse) { min-width: calc(var(--spacing) * 11); } }",
      // regra dentro da media (como fica depois de achatada no build)
      "@media (any-pointer: coarse) { .any-pointer-coarse\\:min-w-11 { min-width: calc(var(--spacing) * 11); } }",
    ];
    expect(formas, css).toContain(css);
  });

  it("botão padrão e de ícone têm 44 px só em tela de toque", () => {
    const padrao = buttonVariants();
    expect(padrao).toContain("h-10");
    expect(padrao).toContain("any-pointer-coarse:h-11");
    const icone = buttonVariants({ size: "icon" });
    expect(icone).toContain("any-pointer-coarse:h-11");
    expect(icone).toContain("any-pointer-coarse:w-11");
    // sm (seletor de loja e "Sair" no cabeçalho do /app e do painel): 32 px
    // com mouse, 44 px no toque (fase 2.4 nas áreas logadas)
    const pequeno = buttonVariants({ size: "sm" });
    expect(pequeno).toContain("h-8");
    expect(pequeno).toContain("any-pointer-coarse:h-11");
  });

  it("RoleGuardLayout: abas numa linha própria com rolagem no celular, sem cortar nada", () => {
    const texto = fonte("src/components/rbac/role-guard-layout.tsx");
    const classesDe = (marcador: string) => {
      const i = texto.indexOf(marcador);
      expect(i, marcador).toBeGreaterThan(-1);
      return (
        texto
          .slice(i)
          .match(/className="([^"]+)"/)?.[1]
          .split(/\s+/) ?? []
      );
    };
    // celular: grade com título e seletor na 1ª linha e as abas na 2ª; md: uma linha
    const cabecalho = classesDe('<div className="container mx-auto grid');
    for (const c of ["grid", "grid-cols-[minmax(0,1fr)_auto]", "md:flex", "md:h-14"]) {
      expect(cabecalho, c).toContain(c);
    }
    // a navegação ocupa a 2ª linha inteira, encolhe e rola sozinha
    const nav = classesDe("<nav");
    for (const c of ["col-span-2", "row-start-2", "min-w-0", "overflow-x-auto"]) {
      expect(nav, c).toContain(c);
    }
    // ordem no DOM = ordem no desktop (título, abas, seletor): o teclado segue a tela
    expect(texto.indexOf("<nav")).toBeLessThan(texto.indexOf("<ContextSwitcher"));
    const seletor = texto.slice(0, texto.indexOf("<ContextSwitcher"));
    expect(seletor.slice(seletor.lastIndexOf("<div"))).toContain("col-start-2 row-start-1");
    // as abas não encolhem nem quebram o texto (rolam)
    expect(texto).toMatch(/className="shrink-0 whitespace-nowrap px-3/);
  });

  it("áreas logadas: links soltos e itens de menu com 44 px de altura no toque", () => {
    for (const [arquivo, trecho] of [
      ["src/routes/_authenticated/app/route.tsx", 'to="/app"'],
      ["src/routes/_authenticated/app/agendar.tsx", "href={`/agendar/"],
      ["src/routes/_authenticated/app/fidelidade.tsx", 'to="/app/agendar"'],
      ["src/routes/_authenticated/app/fidelidade.tsx", 'to="/app/pontos"'],
      // abas do /professional e do /platform (RoleGuardLayout)
      ["src/components/rbac/role-guard-layout.tsx", "key={n.to}"],
      // itens do seletor de contexto e de todo menu suspenso
      ["src/components/ui/dropdown-menu.tsx", "<DropdownMenuPrimitive.Item"],
    ] as const) {
      const texto = fonte(arquivo);
      const posicao = texto.indexOf(trecho);
      expect(posicao, `${arquivo} ${trecho}`).toBeGreaterThan(-1);
      // o primeiro className depois do atributo é o do mesmo elemento
      const classe = texto.slice(posicao).match(/className=(?:"([^"]+)"|\{cn\(\s*"([^"]+)")/);
      expect(classe?.[1] ?? classe?.[2], `${arquivo} ${trecho}`).toContain(
        "any-pointer-coarse:min-h-11",
      );
    }
  });

  it("campo e lista de opções têm 44 px em tela de toque", () => {
    expect(fonte("src/components/ui/input.tsx")).toContain("any-pointer-coarse:h-11");
    expect(fonte("src/components/ui/select.tsx")).toContain("any-pointer-coarse:h-11");
  });

  it("a área invisível cobre 44 × 44 px só em tela de toque", () => {
    expect(ALVO_TOQUE).toContain("any-pointer-coarse:after:h-11");
    expect(ALVO_TOQUE).toContain("any-pointer-coarse:after:w-[max(100%,2.75rem)]");
    expect(ALVO_TOQUE).toContain("any-pointer-coarse:after:content-['']");
    // nenhuma classe da área ampliada vale fora da tela de toque
    for (const classe of ALVO_TOQUE.split(/\s+/).filter(Boolean)) {
      expect(classe.startsWith("any-pointer-coarse:")).toBe(true);
    }
    expect(ALVO_TOQUE_RELATIVO.split(/\s+/)).toContain("relative");
  });

  it("rodapé: cada link tem 44 px de altura e de largura no toque", () => {
    const rodape = fonte("src/components/public/public-footer.tsx");
    // links das colunas (inclui os curtos: Planos, Blog, FAQ, LGPD)
    expect(rodape).toMatch(
      /text-\[13px\][^"]*any-pointer-coarse:min-h-11[^"]*any-pointer-coarse:min-w-11/,
    );
    // e-mail, WhatsApp e preferências de cookies na barra de baixo
    // (só dentro do texto da própria constante, sem atravessar o arquivo)
    expect(rodape).toMatch(/const LINK_BARRA =\s*"[^"]*any-pointer-coarse:min-h-11[^"]*"/);
    expect(rodape).toMatch(/const LINK_BARRA =\s*"[^"]*any-pointer-coarse:min-w-11[^"]*"/);
    // sem espaço extra entre links que já têm 44 px
    expect(rodape).toContain("any-pointer-coarse:space-y-0");
  });

  it("cabeçalho: navegação, tema, Entrar, Teste Grátis e menu móvel com 44 px", () => {
    const cabecalho = fonte("src/components/public/public-header.tsx");
    // cada controle conferido pela própria classe (não por contagem global)
    const controles: Array<[string, RegExp]> = [
      [
        "links da navegação desktop",
        /rounded-full px-4 py-2 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11/,
      ],
      ["botão de tema", /h-9 w-9 any-pointer-coarse:h-11 any-pointer-coarse:w-11/],
      ["Entrar", /sm:flex h-9 any-pointer-coarse:h-11 items-center px-4/],
      ["Teste Grátis", /hidden h-10 any-pointer-coarse:h-11 rounded-full bg-gold/],
      ["botão do menu móvel", /h-10 w-10 any-pointer-coarse:h-11 any-pointer-coarse:w-11/],
      [
        "Agendar agora (menu móvel)",
        /text-gold-ink mb-4 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11/,
      ],
      [
        "links do menu móvel",
        /hover:text-gold-ink any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11/,
      ],
      [
        "Entrar no sistema (menu móvel)",
        /text-lg font-bold text-muted-foreground any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11/,
      ],
      // tem rótulo de texto ("Modo Claro"/"Modo Escuro"), então a largura passa de 44 px
      [
        "tema (menu móvel)",
        /gap-2 text-sm text-muted-foreground any-pointer-coarse:min-h-11"[\s\S]{0,200}Modo Claro/,
      ],
    ];
    for (const [nome, regra] of controles) {
      expect(cabecalho, nome).toMatch(regra);
    }
  });

  it("mostrar senha é um botão real de 44 px, sem área invisível sobre o campo", () => {
    const campoOcultavel = fonte("src/components/auth/password-input.tsx");
    expect(campoOcultavel).toContain("any-pointer-coarse:h-11 any-pointer-coarse:w-11");
    expect(campoOcultavel).toContain("any-pointer-coarse:pr-12");
    expect(campoOcultavel).not.toContain("ALVO_TOQUE");
  });

  it("as perguntas frequentes da home têm linha de 44 px em tela de toque", () => {
    const home = fonte("src/routes/index.tsx");
    // a linha inteira (summary) abre a resposta: ela é o controle, não só o texto
    expect(home).toMatch(
      /<summary className="[^"]*any-pointer-coarse:flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center[^"]*">/,
    );
  });

  it("a bolinha do controle deslizante (calculadora de /planos) tem área de toque de 44 px", () => {
    const slider = fonte("src/components/ui/slider.tsx");
    expect(slider).toContain("ALVO_TOQUE_RELATIVO");
    expect(slider).toMatch(/<SliderPrimitive\.Thumb[\s\S]{0,900}ALVO_TOQUE_RELATIVO/);
  });

  it("os links do logo do login têm linha de 44 px em tela de toque", () => {
    const login = fonte("src/routes/login.tsx");
    // o link com logo e nome (105 x 40 px sem isto) falhava na passada de medidas do CI
    const links = login.match(/<(?:Link|a)[^>]*w-fit[^>]*>/g) ?? [];
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) expect(link).toContain("any-pointer-coarse:min-h-11");
  });

  it("o fechar do aviso de suporte (24 px) tem área de toque de 44 px", () => {
    const suporte = fonte("src/components/public/FloatingWhatsApp.tsx");
    expect(suporte).toMatch(/aria-label="Fechar aviso de suporte"/);
    expect(suporte).toMatch(/onClick=\{fecharBalao\}[\s\S]{0,600}ALVO_TOQUE,/);
  });

  it("na conta do cliente o foco para acima da barra de abas fixa (WCAG 2.4.11)", () => {
    expect(fonte("src/routes/_authenticated/app/route.tsx")).toContain("data-barra-de-abas");
    expect(fonte("src/styles.css")).toMatch(
      /html:has\(nav\[data-barra-de-abas\]\) \{\s*scroll-padding-bottom: calc\(5rem \+ env\(safe-area-inset-bottom\)\);/,
    );
  });
});
