import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// O AdminLayout não adivinha mais a loja (o useCurrentShop caía na "primeira"
// quando havia várias e nenhuma escolhida): usa a loja ativa e, sem ela com
// várias possíveis, mostra o aviso para escolher. As 3 classes /70 da barra
// lateral (contraste AA, commit c37147e) continuam.
const layout = readFileSync("src/routes/_authenticated/admin/route.tsx", "utf8");

describe("AdminLayout e a loja ativa", () => {
  it("usa a loja ativa da área admin, não o fallback da primeira loja", () => {
    expect(layout).toContain('useActiveShop({ kind: "admin" })');
    expect(layout).not.toContain("useCurrentShop(");
  });

  it("com várias lojas e nenhuma escolhida, pede a escolha", () => {
    expect(layout).toMatch(/: precisaEscolher \? \(/);
    expect(layout).toMatch(/Escolha o estabelecimento para\s+continuar/);
    expect(layout).toMatch(/precisaEscolher \? "Escolha o estabelecimento" : "Painel"/);
  });

  it("mantém as 3 classes de contraste da barra lateral", () => {
    expect(layout.match(/text-sidebar-foreground\/70/g)?.length).toBe(3);
  });
  it("sem loja escolhida, nada de loja roda: nem as telas, nem a central humana, nem o banner do plano", () => {
    // as telas só montam com loja resolvida (nem carregando, nem sem escolha, nem sem loja)
    // 1.281: a ajuda da tela entra junto do conteúdo, no mesmo ramo com loja
    expect(layout).toMatch(
      /\) : shop\?\.id \? \(\s*<>\s*<AjudaDaTela shopId=\{shop\.id\} \/>\s*<Outlet \/>/,
    );
    // a única exceção são as telas só da plataforma (/admin/blog), que não leem a loja e montam antes da
    // escolha de loja; a lista e a prova de que só o super_admin as abre: rota-so-da-plataforma.test.ts
    expect(layout).toMatch(/\{montaSemLoja \? \(\s*<Outlet \/>\s*\) : precisaEscolher \? \(/);
    expect(layout).toContain("rbacCheck?.ok === true && rotaSoDaPlataforma(pathname)");
    expect(layout.match(/<Outlet \/>/g)?.length).toBe(2);
    expect(layout).toContain("Nenhum estabelecimento encontrado para a sua conta.");
    // erro ao ler a loja vem antes do "sem loja" (não oferece cadastrar outra)
    expect(layout.indexOf("Não foi possível carregar o estabelecimento agora.")).toBeLessThan(
      layout.indexOf("Nenhum estabelecimento encontrado para a sua conta."),
    );
    // a central humana só monta com loja: o comportamento está em
    // tests/dom/central-humana-do-cabecalho.test.tsx; aqui só o layout a usa com a loja
    expect(layout).toContain("<CentralHumanaDoCabecalho shopId={shop?.id} />");
    expect(layout).not.toContain("<HumanAlertCenter");
    // o banner só monta com a loja; o botão de plano depende do papel (dona e gerência)
    expect(layout).toMatch(/\{shop && \(\s*<TrialBanner\s+shopId=\{shop\.id\}/);
  });
});
