import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/routes/login.tsx"), "utf8");

/**
 * O que estes testes provam, e o que NAO provam -- escrito aqui para ninguem
 * ler "4 passed" e achar que o fluxo de OAuth foi exercitado.
 *
 * PROVAM: a forma do codigo em `src/routes/login.tsx`. Se alguem reintroduzir
 * a navegacao sem sessao, o teste falha.
 *
 * NAO PROVAM: que, em execucao, o usuario nao navega. O `LoginPage` nao e
 * exportado (so `Route`), e renderiza-lo exige contexto do TanStack Router.
 * Um teste de componente real seria melhor, e fica registrado como divida:
 * `tests/dom/mfa-gate-fator-pendente.test.tsx` e `role-guard-error.test.tsx`
 * sao o molde quando isso for feito.
 */

/** Extrai o corpo de `handleOAuth` para assertar sobre ele, nao sobre o arquivo todo. */
function corpoDoHandleOAuth(): string {
  const inicio = source.indexOf("async function handleOAuth");
  if (inicio < 0) throw new Error("handleOAuth nao encontrado em login.tsx");
  // fim: a primeira linha `  }` que fecha a funcao, no mesmo nivel de indentacao
  const fim = source.indexOf("\n  }\n", inicio);
  if (fim < 0) throw new Error("fim de handleOAuth nao encontrado");
  return source.slice(inicio, fim);
}

describe("segurança do login antes da hidratação", () => {
  it("não permite que credenciais sejam submetidas por GET antes do JavaScript assumir o formulário", () => {
    expect(source).toContain('method="post"');
    expect(source).toContain("aria-busy={!hydrated || submitting}");
    expect(source).toMatch(/id="email"[\s\S]*?disabled=\{!hydrated\}/);
    expect(source).toMatch(/id="password"[\s\S]*?disabled=\{!hydrated\}/);
    expect(source).toMatch(/type="submit"[\s\S]*?disabled=\{!hydrated \|\| submitting\}/);
  });
});

describe("OAuth sem URL de provedor não pode navegar como autenticado", () => {
  it("não chama goNext() quando o SDK não devolve data.url", () => {
    const corpo = corpoDoHandleOAuth();

    // O defeito era exatamente esta linha: `if (!data.url) goNext();`.
    // `goNext()` navega para /escolher-contexto (ou /platform) e o usuario
    // seguia como se tivesse sessao, caia em rota protegida e voltava.
    expect(corpo).not.toMatch(/!\s*data\.url\s*\)\s*goNext\s*\(\s*\)/u);
    // Nem em qualquer outra forma de encadear goNext no mesmo `if`.
    expect(corpo).not.toMatch(/if\s*\(\s*!\s*data\.url\s*\)[^{]*goNext/u);
  });

  it("falha fechado: mostra erro e retorna quando falta a URL", () => {
    const corpo = corpoDoHandleOAuth();

    // O `if (!data.url)` existe e tem corpo...
    expect(corpo).toMatch(/if\s*\(\s*!\s*data\.url\s*\)\s*\{/u);
    // ...e esse corpo tem `return` (sem ele, cairia no fim da funcao e voltaria
    // para a tela como se nada tivesse acontecido).
    expect(corpo).toMatch(/if\s*\(\s*!\s*data\.url\s*\)\s*\{[\s\S]*?\breturn\b/u);
    // ...e avisa o usuario com o nome do provedor na mensagem.
    expect(corpo).toMatch(
      /if\s*\(\s*!\s*data\.url\s*\)\s*\{[\s\S]*?toast\.error[\s\S]*?\$\{provider\}/u,
    );
  });

  it("mantém o caminho de erro do SDK antes da checagem de URL", () => {
    const corpo = corpoDoHandleOAuth();

    // `if (error)` continua antes: se o SDK devolveu erro, e aquele erro que
    // deve aparecer, nao a mensagem generica de "provedor nao iniciou".
    const posErro = corpo.indexOf("if (error)");
    const posUrl = corpo.indexOf("if (!data.url)");
    expect(posErro).toBeGreaterThan(-1);
    expect(posUrl).toBeGreaterThan(-1);
    expect(posErro).toBeLessThan(posUrl);
  });
});
