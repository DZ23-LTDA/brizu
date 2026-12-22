import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (caminho: string) => readFileSync(`src/routes/_authenticated/${caminho}`, "utf8");

describe("textos do painel e do perfil", () => {
  it("a frase do Acesso Rápido vale no toque: não fala em mouse", () => {
    const inicio = ler("admin/index.tsx");
    expect(inicio).not.toContain("Passe o mouse");
    expect(inicio).toContain("No menu, marque a estrela ao lado de um item");
  });

  it("menu, saúde do sistema e integrações quebram linha em vez de cortar", () => {
    const menu = ler("admin/route.tsx");
    // o prettier pode quebrar a linha entre a classe e o texto
    expect(menu).toMatch(/line-clamp-2 break-words">\s*\{leaf\.label\}/);
    expect(menu).toMatch(/line-clamp-2 break-words">\s*\{entry\.label\}/);
    expect(ler("admin/index.tsx")).toContain('break-words mt-1">{detail}');
    expect(ler("admin/configuracoes/integracoes.tsx")).not.toContain("line-clamp");
  });

  it("o perfil do cliente não tem dois cartões com o mesmo título", () => {
    expect(ler("app/perfil.tsx")).toContain(">Dados da conta</h2>");
    expect(ler("app/perfil.tsx")).not.toContain(">Seus dados</h2>");
  });
});
