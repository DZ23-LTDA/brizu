import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * O botão dourado "Testar grátis por 30 dias" é UM componente
 * (src/components/public/botao-testar-gratis.tsx). Antes, a home, a vitrine do
 * sistema, /planos e /funcionalidades tinham cada uma a sua marcação: bastava um
 * ajuste numa delas (texto, destino, cor) para as páginas divergirem.
 *
 * Contrato: fora do componente, nenhum arquivo do src escreve o texto do botão.
 * O cartão de plano de /planos ("Testar 30 dias grátis") é outra chamada, com outro
 * texto, e não entra aqui.
 */
const RAIZ = join(__dirname, "..", "..");
const COMPONENTE = "src/components/public/botao-testar-gratis.tsx";

function arquivosTsx(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(dir, e.name);
    if (e.isDirectory()) return arquivosTsx(caminho);
    return /\.tsx?$/.test(e.name) ? [relative(RAIZ, caminho).replace(/\\/g, "/")] : [];
  });
}

const ler = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");

describe('botão "Testar grátis": um componente só', () => {
  it("fora do componente, ninguém escreve o texto do botão", () => {
    const fora = arquivosTsx(join(RAIZ, "src"))
      .filter((a) => a !== COMPONENTE)
      .filter((a) => /Testar\s+grátis\s+por/.test(ler(a)));
    expect(fora).toEqual([]);
  });

  it("as páginas que tinham a marcação própria usam o componente", () => {
    for (const arquivo of [
      "src/routes/index.tsx",
      "src/routes/planos.tsx",
      "src/routes/funcionalidades.tsx",
      "src/components/marketing/vitrine-sistema.tsx",
    ]) {
      expect(ler(arquivo), arquivo).toMatch(/<BotaoTestarGratis\b/);
    }
  });

  it("o componente tem um destino só e não aceita className de fora", () => {
    const fonte = ler(COMPONENTE);
    expect(fonte.match(/<Link\b/g)).toHaveLength(1);
    expect(fonte).toContain('<Link to="/login" search={{ cadastro: true }}>');
    expect(fonte).toContain("Testar grátis por {TRIAL_LABEL}");
    // as cores do botão são conferidas sobre foto e textura: quem usa não troca
    expect(fonte).not.toMatch(/className\??:/);
    // nenhuma página passa className a ele
    const comClasse = arquivosTsx(join(RAIZ, "src")).filter((a) =>
      /<BotaoTestarGratis\b[^>]*\bclassName=/.test(ler(a)),
    );
    expect(comClasse).toEqual([]);
  });
});
