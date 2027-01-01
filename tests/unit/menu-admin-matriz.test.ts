import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertAdminAccess, podeAbrirRotaAdmin } from "@/lib/plataforma/rbac-matrix";
import {
  filtrarNavPorAcesso,
  flatten,
  NAV,
  reordenarFavoritosVisiveis,
} from "@/components/admin-nav-items";
import { PAPEIS_DA_FOTO, rotasDaArvoreGerada, rotasDoAdmin } from "../support/matriz-admin";

// Falhas F1, F2 e F19 da especificação visual: o menu do admin tinha regra própria (uma
// lista da recepção diferente da trava; itens só da dona visíveis ao gerente; "Minhas
// preferências" comentado). Agora o menu é o que a trava deixa abrir.
//
// A trava (a matriz de acesso das ROTAS) só muda por decisão do orquestrador. A foto em
// tests/fixtures/matriz-admin.json é a matriz em vigor; `origem.mudancas` lista CADA célula
// que mudou em relação à foto anterior (commit_anterior), e o teste com git confere que a
// diferença é exatamente essa lista. Mudar a trava sem atualizar a foto quebra o teste;
// mudar a foto sem listar a mudança quebra o teste com git.

type Foto = Record<string, Record<string, string>>;
type Mudanca = { rota: string; papel: string; antes: string; depois: string };
type Arquivo = {
  origem: {
    commit_anterior: string;
    foto_anterior: string;
    arquivo: string;
    sha256_sem_podeAbrirRotaAdmin: string;
    mudancas: Mudanca[];
  };
  matriz: Foto;
};
const ARQUIVO = JSON.parse(readFileSync("tests/fixtures/matriz-admin.json", "utf8")) as Arquivo;
const FOTO = ARQUIVO.matriz;

const MARCA_DA_FUNCAO_NOVA = "\n/**\n * O papel abre esta rota do admin?";
const FONTE_DA_TRAVA = readFileSync("src/lib/plataforma/rbac-matrix.ts", "utf8").replace(
  /\r\n/g,
  "\n",
);

/**
 * Imports da trava que mudaram só de pasta no src/lib (organização por domínio). Cada um entra no hash
 * com o caminho que tinha na foto; qualquer outro import, ou uma troca de módulo, continua mudando o hash.
 */
const IMPORTS_QUE_MUDARAM_DE_PASTA: Array<[atual: string, naFoto: string]> = [
  ['from "@/lib/plataforma/rbac.functions"', 'from "@/lib/rbac.functions"'],
  ['from "@/lib/loja/active-context"', 'from "@/lib/active-context"'],
];

/** O código da trava sem a função do menu, com os imports no caminho que a foto guardou. */
function trava(): string {
  const i = FONTE_DA_TRAVA.indexOf(MARCA_DA_FUNCAO_NOVA);
  let codigo = (i < 0 ? FONTE_DA_TRAVA : FONTE_DA_TRAVA.slice(0, i)).replace(/\n+$/, "") + "\n";
  for (const [atual, naFoto] of IMPORTS_QUE_MUDARAM_DE_PASTA)
    codigo = codigo.split(atual).join(naFoto);
  return codigo;
}

/** O que vem DEPOIS do código da trava: tem de ser só a função do menu, nada a mais. */
const FUNCAO_NOVA_ESPERADA = `/**
 * O papel abre esta rota do admin? É a MESMA decisão da trava (\`assertAdminAccess\`), sem
 * regra própria: o menu usa esta função para mostrar só o que a trava deixa abrir, e nunca
 * um item que redireciona nem esconde um que abre.
 */
export function podeAbrirRotaAdmin(roles: AppRoleStr[], pathname: string): boolean {
  return assertAdminAccess(roles, pathname).ok;
}
`;

/** Arquivo num commit, se houver git com esse commit (CI raso ou contêiner sem git: null). */
function arquivoNoCommit(commit: string, arquivo: string): string | null {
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
  it("é a da foto (papel × rota, todas as rotas)", () => {
    expect(fotoAgora()).toEqual(FOTO);
  });

  it("a foto cobre todas as rotas do admin (rota nova obriga a atualizar a foto)", () => {
    expect(Object.keys(FOTO).sort()).toEqual(rotasDoAdmin());
  });

  it("arquivos de rota, árvore gerada do TanStack e foto têm as MESMAS rotas (nos dois sentidos)", () => {
    const daArvore = rotasDaArvoreGerada();
    expect(daArvore).toEqual(rotasDoAdmin());
    expect(daArvore).toEqual(Object.keys(FOTO).sort());
  });

  it("o código da trava é o da foto (hash): mexer na trava exige foto e decisão novas", () => {
    const hash = createHash("sha256").update(trava()).digest("hex");
    expect(hash).toBe(ARQUIVO.origem.sha256_sem_podeAbrirRotaAdmin);
  });

  it("depois do código da trava há SÓ a função do menu (nada anexado escapa do hash)", () => {
    const i = FONTE_DA_TRAVA.indexOf(MARCA_DA_FUNCAO_NOVA);
    expect(i).toBeGreaterThan(0);
    expect(FONTE_DA_TRAVA.slice(i).replace(/^\n+/, "")).toBe(FUNCAO_NOVA_ESPERADA);
  });

  it("as mudanças listadas batem com a foto ('depois' é o valor em vigor)", () => {
    for (const m of ARQUIVO.origem.mudancas) {
      expect(FOTO[m.rota]?.[m.papel], `${m.rota} ${m.papel}`).toBe(m.depois);
      expect(m.antes).not.toBe(m.depois);
    }
  });

  // Decisões anteriores: Nota fiscal (26/12/2026, da dona, da sócia e da administração) no commit c5a3d560e; Clube de assinatura
  // e Pacotes vendidos (27/12/2026, abrem para a recepção) no e511b6a0b; Metas (26/12/2026, só da dona e da sócia) no 9e9b65375;
  // R59 item 15 (24/12/2026, Comissões e Relatórios só da dona) no 8a7ee8a8; I1 F2 (17/12/2026, a recepção perde a conversa da
  // Sofia no painel) no 6a28af03; LGPD fase 2 (15/12/2026) no 87b2f1d1; recepção (02/12/2026) no a3b3ae7.
  it("Horário da equipe: só a rota nova muda, e a recepção abre para ver", () => {
    const rota = "/admin/horarios-da-equipe";
    expect([...new Set(ARQUIVO.origem.mudancas.map((m) => m.rota))]).toEqual([rota]);
    expect(FOTO[rota]).toEqual(FOTO["/admin/pacotes-vendidos"]);
  });

  it("Nota fiscal e Notas do mês continuam da dona, da sócia e da administração", () => {
    for (const rota of ["/admin/nota-fiscal", "/admin/nota-fiscal/notas"]) {
      const abre = (papel: string) => FOTO[rota]![papel] === "ok";
      expect(["owner", "admin", "manager", "reception"].filter(abre), rota).toEqual([
        "owner",
        "admin",
      ]);
    }
  });

  it("Clube de assinatura e Pacotes vendidos continuam abertos para a recepção", () => {
    for (const rota of ["/admin/clubes", "/admin/pacotes-vendidos"]) {
      expect(FOTO[rota], rota).toMatchObject({
        owner: "ok",
        admin: "ok",
        manager: "ok",
        reception: "ok",
        professional: "->/app",
      });
    }
  });

  // a mesma régua de Comissões, sem precisar da lista de mudanças
  it("Metas da equipe continua só da dona e da sócia", () => {
    expect(FOTO["/admin/metas"]).toEqual(FOTO["/admin/comissoes"]);
    expect(FOTO["/admin/metas"]).toMatchObject({
      owner: "ok",
      admin: "->/admin",
      manager: "->/admin",
      reception: "->/admin",
      professional: "->/app",
    });
  });

  const anterior = arquivoNoCommit(ARQUIVO.origem.commit_anterior, ARQUIVO.origem.foto_anterior);
  it.skipIf(anterior === null)(
    "a diferença para a foto anterior (git show) é EXATAMENTE a lista de mudanças",
    () => {
      const fotoAnterior = (JSON.parse(anterior!) as { matriz: Foto }).matriz;
      const diferencas: Mudanca[] = [];
      for (const rota of Object.keys(FOTO)) {
        for (const papel of Object.keys(FOTO[rota]!)) {
          const antes = fotoAnterior[rota]?.[papel] ?? "(sem)";
          const depois = FOTO[rota]![papel]!;
          if (antes !== depois) diferencas.push({ rota, papel, antes, depois });
        }
      }
      const ordena = (a: Mudanca, b: Mudanca) =>
        `${a.rota}|${a.papel}`.localeCompare(`${b.rota}|${b.papel}`);
      expect(diferencas.sort(ordena)).toEqual([...ARQUIVO.origem.mudancas].sort(ordena));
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

  it("'Minhas preferências' volta ao menu de quem abre a tela (F1), recepção incluída", () => {
    for (const papel of ["owner", "admin", "manager", "reception", "super_admin"] as const) {
      const itens = flatten(filtrarNavPorAcesso(NAV, [papel]));
      expect(itens.find((l) => l.to === "/admin/preferencias")?.label).toBe("Minhas preferências");
    }
  });

  it("recepção vê as telas que a trava lhe abre (F19) e não vê as que redirecionam", () => {
    const itens = flatten(filtrarNavPorAcesso(NAV, ["reception"])).map((l) => l.to);
    for (const to of [
      "/admin",
      "/admin/hoje",
      "/admin/agenda",
      "/admin/clientes",
      "/admin/grupos",
      "/admin/lembretes",
      "/admin/atendimento",
      "/admin/preferencias",
    ]) {
      expect(itens).toContain(to);
    }
    // decisão de 02/12/2026: sem conectar o WhatsApp e sem campanhas em massa
    for (const to of [
      "/admin/financeiro",
      "/admin/servicos",
      "/admin/whatsapp",
      "/admin/mensagens",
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
