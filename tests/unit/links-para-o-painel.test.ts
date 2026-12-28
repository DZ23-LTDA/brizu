import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Endereço do painel que SAI do app (e-mail, WhatsApp, push, volta do provedor) passa por linkParaATelaDaLoja: direto em
 * /admin/..., quem é gestão em dois estabelecimentos abre o errado e o profissional cai na área do cliente.
 */
const fontes = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => join("src", f).replaceAll("\\", "/"));

/**
 * Endereço completo do painel (`${origem}/admin/...` ou origem + "/admin/...") ou caminho do painel no `url`/`link` de um
 * aviso. Navegação de dentro do app (`to: "/admin/..."`) fica de fora: ali o estabelecimento já está escolhido.
 */
const DIRETO =
  /\}\/(?:admin|professional)\b|\b(?:url|link|href)\s*:\s*["'`]\/(?:admin|professional)\b|\+\s*["'`]\/(?:admin|professional)\b|new URL\(\s*["'`]\/(?:admin|professional)\b/g;
const acusar = (texto: string) => [...texto.matchAll(DIRETO)].map((m) => m[0]);

const PERMITIDOS: Record<string, number> = {
  // volta do Google ao mesmo navegador que saiu: o perfil é da pessoa, não de um estabelecimento
  "src/lib/quest/google-calendar-api.server.ts": 1,
  // desenho da barra de endereço na página de vendas: não é link
  "src/components/marketing/vitrine-sistema.tsx": 2,
  // atalho da equipe da plataforma para a entrada do painel, sem estabelecimento nem tela
  "src/routes/_authenticated/platform.index.tsx": 1,
};

describe("links do painel que saem do app", () => {
  it("nenhum aponta direto para o painel", () => {
    expect(fontes.length).toBeGreaterThan(300);
    const achados = Object.fromEntries(
      fontes
        .map((f) => [f, acusar(readFileSync(f, "utf8")).length] as const)
        .filter(([, n]) => n > 0),
    );
    expect(achados).toEqual(PERMITIDOS);
  });

  it.each([
    "link: `${origemDoSite()}/admin/hoje`",
    'url: "/admin/agenda"',
    "url: `/admin/agenda`",
    "return_url: `${base}/admin/assinaturas`",
    "const texto = `Veja em ${origem}/professional/agenda`",
    'const link = origemDoSite() + "/admin/caixa"',
    'new URL("/admin/hoje", origem)',
  ])("acusa um link novo fora do padrão: %s", (linha) => {
    expect(acusar(linha)).toHaveLength(1);
  });
});
