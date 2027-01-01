import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * REGRESSÃO DO CTA "Teste Grátis" DO CABEÇALHO PÚBLICO.
 *
 * Medido em produção (07/11/2026): em `/planos`, o cabeçalho renderizava
 *
 *     <Link to="/planos">Teste Grátis</Link>
 *
 * ou seja, **um link para a página em que o usuário já estava**. O CTA principal da
 * página de preços não levava a lugar nenhum.
 *
 * O cadastro real vive em `/login`, no modo `isSignup` (ativado pelo botão
 * "Cadastre sua barbearia"). O CTA tem de levar para lá.
 *
 * Este teste lê a FONTE do componente em vez de renderizá-lo porque o destino do
 * `<Link>` é uma prop do router, e não um atributo `href` no HTML estático.
 */

const RAIZ = join(__dirname, "..", "..");

function fonteDoHeader(): string {
  return readFileSync(join(RAIZ, "src/components/public/public-header.tsx"), "utf8");
}

/**
 * A tag `<Link ...>` que envolve o texto "Teste Grátis".
 *
 * Pega a ÚLTIMA abertura de `<Link` antes do texto — é a que o envolve. Fazer isso por
 * janela de caracteres é frágil: um comentário longo entre a tag e o texto desloca a
 * janela e o teste passa a medir a coisa errada (aconteceu na primeira versão).
 */
function linkDoCta(fonte: string): string {
  const indiceTexto = fonte.indexOf("Teste Grátis");
  if (indiceTexto < 0) throw new Error("o CTA 'Teste Grátis' não existe mais no cabeçalho");

  const abertura = fonte.lastIndexOf("<Link", indiceTexto);
  if (abertura < 0) throw new Error("'Teste Grátis' não está envolvido por um <Link>");

  const fechamento = fonte.indexOf(">", abertura);
  return fonte.slice(abertura, fechamento + 1);
}

describe("CTA do cabeçalho público", () => {
  it("não aponta o 'Teste Grátis' para /planos (link circular na própria /planos)", () => {
    expect(linkDoCta(fonteDoHeader())).not.toMatch(/to="\/planos"/);
  });

  it("leva o 'Teste Grátis' ao cadastro real (/login)", () => {
    expect(linkDoCta(fonteDoHeader())).toMatch(/to="\/login"/);
  });

  it("mantém o cadastro acessível pelo modo isSignup em /login", () => {
    const login = readFileSync(join(RAIZ, "src/routes/login.tsx"), "utf8");

    // Se isto quebrar, o CTA do cabeçalho aponta para uma tela que não cria conta.
    expect(login).toContain("isSignup");
    expect(login).toMatch(/supabase\.auth\.signUp/);
    expect(login).toContain('to: "/comecar"');
  });
});
