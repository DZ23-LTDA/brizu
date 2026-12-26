import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guarda da fatia 2 do G0 do CPU da hidratação do /agendar: o que fica fora do
 * componente de uma rota (loader, head, beforeLoad, validateSearch e o que eles
 * importam) vai para o pacote de entrada de TODAS as páginas. Estas regras
 * impedem que o código tirado de lá volte sem ninguém notar.
 */

const ler = (arquivo: string) => readFileSync(arquivo, "utf8");

function arquivosDeRota(pasta: string): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) return arquivosDeRota(caminho);
    return caminho.endsWith(".tsx") ? [caminho] : [];
  });
}

describe("código de rota fora do pacote de entrada", () => {
  it("rota .tsx só exporta Route (o separador do TanStack mantém na entrada o que a rota exporta)", () => {
    const comExtra = arquivosDeRota("src/routes").filter((arquivo) => {
      const fonte = ler(arquivo);
      const declarados = [
        ...fonte.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm),
      ].map((m) => m[1]);
      // export default, export { X } e reexport também contam
      return (
        declarados.some((nome) => nome !== "Route") ||
        /^export\s+default\b/m.test(fonte) ||
        /^export\s*(?:type\s*)?\{/m.test(fonte) ||
        /^export\s*\*/m.test(fonte)
      );
    });
    expect(comExtra).toEqual([]);
  });

  it("a página do /horario vem de outro módulo, referenciada só pelo component", () => {
    const rota = ler("src/routes/horario.tsx");
    expect(rota).toMatch(
      /import \{ PaginaDoHorario \} from "@\/components\/horario\/pagina-do-horario";/,
    );
    expect(rota).toMatch(/component: PaginaDoHorario,/);
  });

  it("o artigo do blog não divide constante local entre head e componente", () => {
    // a constante dividida levava o PostShell (cabeçalho e rodapé públicos) para a entrada
    expect(ler("src/routes/blog.$slug.tsx")).not.toMatch(/^const\s+SITE_URL\b/m);
  });
});
