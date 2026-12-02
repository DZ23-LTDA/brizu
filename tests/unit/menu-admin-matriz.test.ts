import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertAdminAccess, podeAbrirRotaAdmin } from "@/lib/rbac-matrix";
import {
  filtrarNavPorAcesso,
  flatten,
  NAV,
  reordenarFavoritosVisiveis,
} from "@/components/admin-nav-items";
import { PAPEIS_DA_FOTO, rotasDaArvoreGerada, rotasDoAdmin } from "../support/matriz-admin";

// Falhas F1, F2 e F19 da especificação visual: o menu do admin tinha regra própria
// (uma lista da recepção diferente da trava; itens só da dona visíveis ao gerente; "Minhas
// preferências" comentado). Agora o menu é o que a trava deixa abrir. A trava (a matriz de
// acesso das ROTAS) NÃO mudou: a foto abaixo foi tirada do código ANTES desta mudança.

type Foto = Record<string, Record<string, string>>;
type Arquivo = {
  origem: { commit_base: string; arquivo: string; sha256_sem_podeAbrirRotaAdmin: string };
  matriz: Foto;
};
const ARQUIVO = JSON.parse(
  readFileSync("tests/fixtures/matriz-admin-antes.json", "utf8"),
) as Arquivo;
const FOTO_ANTES = ARQUIVO.matriz;

const MARCA_DA_FUNCAO_NOVA = "\n/**\n * O papel abre esta rota do admin?";
const FONTE_DA_TRAVA = readFileSync("src/lib/rbac-matrix.ts", "utf8").replace(/\r\n/g, "\n");

/** O código da trava sem a função nova do menu (o que existia no commit-base). */
function trava(): string {
  const i = FONTE_DA_TRAVA.indexOf(MARCA_DA_FUNCAO_NOVA);
  return (i < 0 ? FONTE_DA_TRAVA : FONTE_DA_TRAVA.slice(0, i)).replace(/\n+$/, "") + "\n";
}

/** O que vem DEPOIS do código-base: tem de ser só a função do menu, nada a mais. */
const FUNCAO_NOVA_ESPERADA = `/**
 * O papel abre esta rota do admin? É a MESMA decisão da trava (\`assertAdminAccess\`), sem
 * regra própria: o menu usa esta função para mostrar só o que a trava deixa abrir, e nunca
 * um item que redireciona nem esconde um que abre.
 */
export function podeAbrirRotaAdmin(roles: AppRoleStr[], pathname: string): boolean {
  return assertAdminAccess(roles, pathname).ok;
}
`;

/** Conteúdo do arquivo no commit-base, se houver git com esse commit (CI raso ou contêiner sem git: null). */
function arquivoNoCommitBase(commit: string, arquivo: string): string | null {
  try {
    return execFileSync("git", ["show", `${commit}:${arquivo}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function fotoAgora(): Foto {
  const foto: Foto = {};
  for (const rota of rotasDoAdmin()) {
    foto[rota] = {};
    for (const [nome, papeis] of Object.entries(PAPEIS_DA_FOTO)) {
      const r = assertAdminAccess(papeis, rota);
      foto[rota][nome] = r.ok ? "ok" : `->${r.redirect}`;
    }
  }
  return foto;
}

describe("matriz de acesso das rotas do admin", () => {
  it("é a mesma de antes da mudança do menu (papel × rota, todas as rotas)", () => {
    expect(fotoAgora()).toEqual(FOTO_ANTES);
  });

  it("a foto cobre todas as rotas do admin (rota nova obriga a atualizar a foto)", () => {
    expect(Object.keys(FOTO_ANTES).sort()).toEqual(rotasDoAdmin());
  });

  it("arquivos de rota, árvore gerada do TanStack e foto têm as MESMAS rotas (nos dois sentidos)", () => {
    const daArvore = rotasDaArvoreGerada();
    expect(daArvore).toEqual(rotasDoAdmin());
    expect(daArvore).toEqual(Object.keys(FOTO_ANTES).sort());
  });

  it("o código da trava é byte a byte o do commit-base (só a função do menu foi somada)", () => {
    // A foto e este hash vêm do commit-base (122a77d), conferidos com `git show` quando a
    // foto foi tirada. Mexer na lógica da trava quebra este teste: atualizar o hash é uma
    // decisão de autorização que passa pelo orquestrador, não um ajuste de teste.
    const hash = createHash("sha256").update(trava()).digest("hex");
    expect(hash).toBe(ARQUIVO.origem.sha256_sem_podeAbrirRotaAdmin);
  });

  it("depois do código-base há SÓ a função do menu (nada anexado escapa do hash)", () => {
    const i = FONTE_DA_TRAVA.indexOf(MARCA_DA_FUNCAO_NOVA);
    expect(i).toBeGreaterThan(0);
    expect(FONTE_DA_TRAVA.slice(i).replace(/^\n+/, "")).toBe(FUNCAO_NOVA_ESPERADA);
  });

  const base = arquivoNoCommitBase(ARQUIVO.origem.commit_base, ARQUIVO.origem.arquivo);
  it.skipIf(base === null)(
    "o hash guardado é o do arquivo no commit-base (confere com git show quando há git)",
    () => {
      const doBase = base!.replace(/\r\n/g, "\n").replace(/\n+$/, "") + "\n";
      expect(createHash("sha256").update(doBase).digest("hex")).toBe(
        ARQUIVO.origem.sha256_sem_podeAbrirRotaAdmin,
      );
    },
  );
});

describe("menu do admin = o que a trava deixa abrir", () => {
  const rotas = new Set(rotasDoAdmin());
  const todosOsItens = flatten(NAV).map((l) => l.to);

  it("todo item do menu aponta para uma rota que existe", () => {
    for (const to of todosOsItens) expect(rotas.has(to), to).toBe(true);
  });

  it("não há item repetido", () => {
    expect(new Set(todosOsItens).size).toBe(todosOsItens.length);
  });

  for (const [nome, papeis] of Object.entries(PAPEIS_DA_FOTO)) {
    it(`${nome}: item visível ⇔ a trava abre (nenhum redireciona, nenhum escondido)`, () => {
      const visiveis = new Set(flatten(filtrarNavPorAcesso(NAV, papeis)).map((l) => l.to));
      for (const to of todosOsItens) {
        const abre = assertAdminAccess(papeis, to).ok;
        expect(visiveis.has(to), `${nome} ${to}`).toBe(abre);
        expect(podeAbrirRotaAdmin(papeis, to)).toBe(abre);
      }
    });
  }

  it("grupo sem nenhum item visível some do menu", () => {
    for (const papeis of Object.values(PAPEIS_DA_FOTO)) {
      for (const e of filtrarNavPorAcesso(NAV, papeis)) {
        if ("children" in e) expect(e.children.length).toBeGreaterThan(0);
      }
    }
  });

  it("'Minhas preferências' volta ao menu de quem abre a tela (F1)", () => {
    for (const papel of ["owner", "admin", "manager", "super_admin"] as const) {
      const itens = flatten(filtrarNavPorAcesso(NAV, [papel]));
      expect(itens.find((l) => l.to === "/admin/preferencias")?.label).toBe("Minhas preferências");
    }
  });

  it("recepção vê as telas que a trava já lhe abre (F19) e não vê as que redirecionam", () => {
    const itens = flatten(filtrarNavPorAcesso(NAV, ["reception"])).map((l) => l.to);
    for (const to of [
      "/admin",
      "/admin/agenda",
      "/admin/clientes",
      "/admin/grupos",
      "/admin/mensagens",
      "/admin/lembretes",
      "/admin/whatsapp",
      "/admin/atendimento",
    ]) {
      expect(itens).toContain(to);
    }
    for (const to of [
      "/admin/financeiro",
      "/admin/servicos",
      "/admin/hoje",
      "/admin/whatsapp-templates",
    ]) {
      expect(itens).not.toContain(to);
    }
  });

  it("gerente e admin não veem itens só da dona (F2: antes apareciam e redirecionavam)", () => {
    for (const papel of ["manager", "admin"] as const) {
      const itens = flatten(filtrarNavPorAcesso(NAV, [papel])).map((l) => l.to);
      for (const to of [
        "/admin/financeiro",
        "/admin/financeiro/cartoes",
        "/admin/configuracoes",
        "/admin/acessos",
        "/admin/assinaturas",
        "/admin/protecao",
        "/admin/whatsapp-templates",
      ]) {
        expect(itens, `${papel} ${to}`).not.toContain(to);
      }
      expect(itens).toContain("/admin/servicos");
    }
  });

  it("existe uma só lista de rotas da recepção (a da trava)", () => {
    const menu = readFileSync("src/components/admin-nav-items.ts", "utf8");
    expect(menu).not.toMatch(/RECEPTION_ALLOWED/);
  });
});

describe("Acesso rápido: reordenar com favoritos escondidos neste contexto", () => {
  // H1/H2 = favoritos que valem em outra loja (escondidos aqui)
  const favs = ["A", "H1", "B", "C", "H2"];
  const visiveis = ["A", "B", "C"];
  const exibida = (lista: string[]) => lista.filter((x) => visiveis.includes(x));

  it("sem escondidos, é o mesmo arrastar de sempre (remove e insere no índice do alvo)", () => {
    expect(reordenarFavoritosVisiveis(["A", "B", "C"], ["A", "B", "C"], 0, 2)).toEqual([
      "B",
      "C",
      "A",
    ]);
    expect(reordenarFavoritosVisiveis(["A", "B", "C"], ["A", "B", "C"], 2, 0)).toEqual([
      "C",
      "A",
      "B",
    ]);
    expect(reordenarFavoritosVisiveis(["A", "B"], ["A", "B"], 0, 1)).toEqual(["B", "A"]);
  });

  it.each([
    [0, 1, ["B", "A", "C"]],
    [0, 2, ["B", "C", "A"]],
    [2, 0, ["C", "A", "B"]],
    [1, 0, ["B", "A", "C"]],
    [1, 2, ["A", "C", "B"]],
  ])(
    "de %i para %i: a lista exibida fica %j e os escondidos não saem do lugar",
    (de, para, esperado) => {
      const nova = reordenarFavoritosVisiveis(favs, visiveis, de, para);
      expect(exibida(nova)).toEqual(esperado);
      expect(nova[1]).toBe("H1");
      expect(nova[4]).toBe("H2");
      expect([...nova].sort()).toEqual([...favs].sort());
    },
  );

  it("índice fora da lista ou igual não muda nada", () => {
    expect(reordenarFavoritosVisiveis(favs, visiveis, 1, 1)).toBe(favs);
    expect(reordenarFavoritosVisiveis(favs, visiveis, 0, 9)).toBe(favs);
    expect(reordenarFavoritosVisiveis(favs, visiveis, -1, 0)).toBe(favs);
  });
});
