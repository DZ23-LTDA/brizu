import { test, expect, type Page } from "@playwright/test";

/**
 * Acessibilidade — verificações estruturais, sem depender de axe-core.
 *
 * Não é auditoria completa de WCAG: contraste e ordem de foco visual exigem
 * ferramenta dedicada. O que está aqui são as classes que quebram o uso por
 * leitor de tela e por teclado, e que dá para afirmar sem ambiguidade a partir
 * do DOM. Cada asserção lista o elemento culpado, para o defeito ser corrigível
 * sem investigação.
 */

const PAGINAS = ["/", "/planos", "/login", "/sou-cliente", "/agendar/barbearia-e2e"];

async function violacoes(page: Page) {
  return page.evaluate(() => {
    const problemas: string[] = [];

    /**
     * Elemento escondido da tecnologia assistiva não é violação.
     *
     * Isto não é complacência: o Radix renderiza um `<input type=checkbox>`
     * proxy com `aria-hidden="true"`, `tabindex="-1"` e `opacity:0` ao lado do
     * `<button role="checkbox">` de verdade. Contar esse proxy como "campo sem
     * rótulo" faria o teste apontar um defeito que não existe — e alguém
     * "corrigiria" o componente com base numa medição errada.
     */
    const escondidoDaAT = (el: Element): boolean =>
      // `hidden` hoje e `boolean | "until-found"`; "until-found" tambem esconde,
      // entao a coercao e o comportamento correto, nao um atalho de tipo.
      !!el.closest('[aria-hidden="true"]') || !!(el as HTMLElement).hidden;

    /**
     * `<label for>` dá nome acessível a QUALQUER elemento rotulável — e
     * `button` é um deles, não só `input`. O checkbox do Radix é um
     * `<button role="checkbox">` rotulado exatamente assim.
     */
    const temLabelAssociado = (el: Element): boolean => {
      const id = el.getAttribute("id");
      if (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) return true;
      return !!el.closest("label");
    };
    const desc = (el: Element) => {
      const id = el.id ? `#${el.id}` : "";
      const cls =
        el.className && typeof el.className === "string"
          ? `.${el.className.split(/\s+/).slice(0, 2).join(".")}`
          : "";
      return `${el.tagName.toLowerCase()}${id}${cls}`;
    };

    // Imagem sem alternativa textual. `alt=""` é válido (decorativa) — o que
    // não pode é o atributo ausente.
    document.querySelectorAll("img:not([alt])").forEach((el) => {
      if (escondidoDaAT(el)) return;
      problemas.push(`img sem alt: ${desc(el)} src=${(el as HTMLImageElement).src.slice(-60)}`);
    });

    // Controle sem nome acessível: leitor de tela anuncia "botão", e só.
    document.querySelectorAll("button, a[href]").forEach((el) => {
      if (escondidoDaAT(el)) return;
      const texto = (el.textContent ?? "").trim();
      const rotulo = el.getAttribute("aria-label") ?? el.getAttribute("title") ?? "";
      const rotuladoPor = el.getAttribute("aria-labelledby");
      const temImagemComAlt = el.querySelector("img[alt]:not([alt=''])");
      if (!texto && !rotulo && !rotuladoPor && !temImagemComAlt && !temLabelAssociado(el)) {
        problemas.push(`controle sem nome acessível: ${desc(el)}`);
      }
    });

    // Campo de formulário sem rótulo associado.
    document.querySelectorAll("input, select, textarea").forEach((el) => {
      const tipo = el.getAttribute("type");
      if (tipo === "hidden" || tipo === "submit" || tipo === "button") return;
      if (escondidoDaAT(el) || el.getAttribute("aria-hidden") === "true") return;
      const aria = el.getAttribute("aria-label") ?? el.getAttribute("aria-labelledby");
      if (!temLabelAssociado(el) && !aria) {
        problemas.push(`campo sem rótulo: ${desc(el)}`);
      }
    });

    return problemas;
  });
}

for (const caminho of PAGINAS) {
  test(`acessibilidade estrutural em ${caminho}`, async ({ page }) => {
    await page.goto(caminho);
    await page.waitForLoadState("networkidle").catch(() => {});

    // O idioma precisa estar declarado: sem isso o leitor de tela lê português
    // com fonemas de inglês.
    await expect(page.locator("html")).toHaveAttribute("lang", /pt/i);

    // Pelo menos um h1 com texto.
    //
    // A asserção é sobre o DOM estar montado, não sobre a animação de entrada
    // ter terminado: leitor de tela lê a árvore, não o `opacity`. Usar
    // `toBeVisible` aqui deixava o teste instável na home, cujo herói entra com
    // transição — e teste instável some do radar, que é pior que não existir.
    const h1 = page.locator("h1").first();
    await h1.waitFor({ state: "attached", timeout: 25_000 });
    const titulo = ((await h1.textContent()) ?? "").trim();
    expect(titulo.length, `${caminho} precisa de um <h1> com texto`).toBeGreaterThan(0);

    // A página tem de CHEGAR a um estado acessível dentro do prazo — medir uma
    // única vez, cedo, flagra componente ainda montando e produz teste
    // instável. Teste instável some do radar, o que é pior que não existir.
    let ultimas: string[] = [];
    await expect
      .poll(
        async () => {
          ultimas = await violacoes(page);
          return ultimas.length;
        },
        { timeout: 20_000, message: `violações de acessibilidade em ${caminho}` },
      )
      .toBe(0);

    // O `poll` só reporta a contagem; a lista concreta sai aqui, para o defeito
    // ser corrigível sem abrir o trace.
    expect(ultimas, `${caminho}:\n  ${ultimas.join("\n  ")}`).toHaveLength(0);
  });
}

test("navegação por teclado alcança o conteúdo principal", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const primeiro = await page.evaluate(() => {
    const el = document.activeElement;
    return el ? `${el.tagName.toLowerCase()}:${(el.textContent ?? "").trim().slice(0, 40)}` : "";
  });
  // O primeiro tab deve cair em algo focável e identificável — idealmente um
  // "pular para o conteúdo".
  expect(primeiro.length, "primeiro Tab não encontrou elemento focável").toBeGreaterThan(0);
});
