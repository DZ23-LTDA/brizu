import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { FAQ, FAQ_HOME } from "@/lib/conteudo/faq-publico";

import {
  NOTA_RAMO_FORA_DA_VITRINE,
  RAMOS,
  capaPadraoDaEmpresa,
  gruposParaEscolher,
  nomesDosRamos,
  RAMO_IDS,
  type RamoId,
  ramoNaVitrine,
  ramosDaEmpresa,
} from "@/lib/loja/ramos";
import { SERVICOS_SUGERIDOS, sugestoesParaRamos } from "@/lib/loja/servicos-sugeridos";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { segmentForCategory, segmentosNaVitrine } from "@/lib/marketplace/verticals";

// A vitrine do Brizu vende atendimento individual com hora marcada. Ramos de turma,
// matrícula e acesso livre saem DA VITRINE, mas ficam no cadastro, no banco e na busca
// por texto (uma loja pode vender aula individual).
const FORA_DA_VITRINE = ["academia"];

describe("vitrine só com atendimento individual (catálogo)", () => {
  it("só a academia (Pilates e personal) fica fora da vitrine, e todos os 15 ramos seguem no cadastro", () => {
    expect(
      RAMOS.filter((r) => !ramoNaVitrine(r))
        .map((r) => r.id)
        .sort(),
    ).toEqual([...FORA_DA_VITRINE].sort());
    expect(RAMOS.map((r) => r.id).sort()).toEqual([...RAMO_IDS].sort());
    expect(RAMOS).toHaveLength(15);
  });

  it("um ramo fora da vitrine continua válido para a empresa (loja já cadastrada)", () => {
    expect(ramosDaEmpresa(["academia", "salao"]).map((r) => r.id)).toEqual(["academia", "salao"]);
  });

  it("os chips da vitrine não trazem os segmentos de fora; o segmento segue casando serviços", () => {
    const ids = segmentosNaVitrine(CURRENT_VERTICAL).map((s) => s.id);
    for (const fora of FORA_DA_VITRINE) expect(ids).not.toContain(fora);
    expect(ids).toEqual(expect.arrayContaining(["cabelo", "tattoo", "terapias", "estetica"]));
    // o segmento segue casando categorias de pilates e personal (rótulo do cartão da loja)
    expect(segmentForCategory(CURRENT_VERTICAL, "Aula de pilates")).toBe("academia");
    // academia de acesso livre não é o que o Brizu atende: musculação e crossfit não viram o segmento
    expect(segmentForCategory(CURRENT_VERTICAL, "Musculação")).not.toBe("academia");
    expect(segmentForCategory(CURRENT_VERTICAL, "Crossfit")).not.toBe("academia");
    // turma e acesso livre não: "treino funcional", "treino" solto, yoga e ioga (aula individual
    // de yoga aparece pelo nome do serviço, não por este segmento)
    // nem por pedaço de palavra
    for (const c of [
      "Treino funcional",
      "Treino",
      "Aula de yoga",
      "Ioga",
      "Funcional",
      "Personalizado",
      "Treino individualizado",
      "Corte personalizado",
    ])
      expect(segmentForCategory(CURRENT_VERTICAL, c), c).not.toBe("academia");
    // o que o segmento promete: pilates, personal e treino individual
    for (const c of ["Pilates", "Personal trainer", "Personal", "Treino individual"])
      expect(segmentForCategory(CURRENT_VERTICAL, c), c).toBe("academia");
    // turma e curso não são segmento: nem rótulo
    expect(segmentForCategory(CURRENT_VERTICAL, "Workshop de atendimento")).toBeNull();
    expect(segmentForCategory(CURRENT_VERTICAL, "Aula de dança")).toBeNull();
  });

  it("os segmentos de fora da vitrine têm o mesmo id de um ramo marcado como fora", () => {
    const segmentosFora = CURRENT_VERTICAL.segments
      .filter((s) => !segmentosNaVitrine(CURRENT_VERTICAL).some((v) => v.id === s.id))
      .map((s) => s.id)
      .sort();
    expect(segmentosFora).toEqual([...FORA_DA_VITRINE].sort());
  });

  it("a nota do cadastro é franca e não promete nada para depois", () => {
    expect(NOTA_RAMO_FORA_DA_VITRINE).toBe(
      "Funciona para atendimento individual com hora marcada, sem turmas nem matrículas. Clientes acham você pela busca e pelo seu link; os filtros por ramo do site não mostram este.",
    );
    expect(NOTA_RAMO_FORA_DA_VITRINE).not.toMatch(/em breve|\blogo\b|\bainda\b|futuro|novidade/i);
  });
});

// ---- a home (cartões, etiquetas e textos) -------------------------------------------------

const RAMO_POR_ID = new Map(RAMOS.map((r) => [r.id, r]));
const ler = (caminho: string) => readFileSync(caminho, "utf8");

// os dados da home ficam no próprio arquivo (o teste de contraste das fotos lê o JSX dali)
const HOME = ler("src/routes/index.tsx");
const SEGMENTOS_DA_HOME = [
  ...HOME.matchAll(
    /titulo: "([^"]+)",\s*busca: "([^"]+)",\s*img: "([^"]+)",\s*alt: "([^"]+)",\s*ramo: "([a-z]+)"/g,
  ),
].map((m) => ({ titulo: m[1], busca: m[2], img: m[3], alt: m[4], ramo: m[5] }));
const OUTRAS_CATEGORIAS = [...HOME.matchAll(/\{ nome: "([^"]+)", ramo: "([a-z]+)" \}/g)].map(
  (m) => ({ nome: m[1], ramo: m[2] }),
);
const BUSCAS_POPULARES = [
  ...(HOME.match(/const BUSCAS_POPULARES = \[(.*?)\];/s)?.[1] ?? "").matchAll(/"([^"]+)"/g),
].map((m) => m[1]);

// termos de turma, matrícula e acesso livre: não podem aparecer como oferta pública
const FORA =
  /\b(pilates|yoga|dan[cç]a|lutas?|jiu-?jitsu|academias?|personal|medita[cç][aã]o|hidrogin[aá]stica|cursos?|escolas?)\b/i;

describe("vitrine só com atendimento individual (home)", () => {
  it("cada cartão e cada etiqueta da home aponta um ramo que está na vitrine", () => {
    expect(SEGMENTOS_DA_HOME).toHaveLength(7);
    expect(OUTRAS_CATEGORIAS).toHaveLength(9);
    expect(BUSCAS_POPULARES).toHaveLength(5);
    for (const item of [...SEGMENTOS_DA_HOME, ...OUTRAS_CATEGORIAS]) {
      const ramo = RAMO_POR_ID.get(item.ramo as RamoId);
      expect(ramo, `ramo ${item.ramo} existe no catálogo`).toBeDefined();
      expect(ramoNaVitrine(ramo!), `${"titulo" in item ? item.titulo : item.nome}`).toBe(true);
    }
  });

  it("a home mostra 7 cartões com foto (o primeiro é o destaque) e nenhum termo de fora", () => {
    expect(SEGMENTOS_DA_HOME.map((s) => s.titulo)).toEqual([
      "Cabelo",
      "Barba & visagismo",
      "Unhas",
      "Estética facial",
      "Massagem",
      "Tattoo & piercing",
      "Terapias integrativas",
    ]);
    const textos = [
      ...BUSCAS_POPULARES,
      ...SEGMENTOS_DA_HOME.flatMap((s) => [s.titulo, s.busca, s.alt]),
      ...OUTRAS_CATEGORIAS.map((c) => c.nome),
    ];
    for (const t of textos) expect(t, t).not.toMatch(FORA);
  });

  it("a página inicial, o rodapé, o login e os textos de SEO não citam os termos de fora", () => {
    const arquivos = [
      "src/routes/index.tsx",
      "src/components/marketing/carrossel-da-home.tsx",
      "src/components/public/public-footer.tsx",
      "src/routes/login.tsx",
      "src/routes/__root.tsx",
      "src/routes/blog.index.tsx",
      "src/routes/sobre.tsx",
      "src/lib/conteudo/discoverability.ts",
      "public/llms.txt",
      "src/routes/llms-full[.]txt.ts",
    ];
    for (const a of arquivos) {
      // tira só a ressalva franca (o que NÃO existe), não a linha inteira
      const linhas = ler(a)
        .replace(
          /\(pilates e personal com hora marcada servem; academia de acesso livre, turmas, matrículas e cursos não\)/,
          "",
        )
        .split("\n");
      const achado = linhas.find((l) => FORA.test(l));
      expect(achado, `${a}: ${achado}`).toBeUndefined();
    }
    // o subtítulo da vertical do Brizu também
    const sub = CURRENT_VERTICAL.marketplaceSubtitle;
    expect(sub).not.toMatch(FORA);
  });

  it("o FAQ responde com franqueza: tattoo e aula individual sim; turma, matrícula e acesso livre ainda não", () => {
    const resposta = FAQ.find((f) => f.q.startsWith("O Brizu serve para academia"))?.a ?? "";
    expect(resposta).toContain("Tatuagem e piercing, sim");
    expect(resposta).toMatch(/Pilates e personal com hora marcada/);
    expect(resposta).toContain(
      "Academia de acesso livre, turmas, matrículas e cursos o Brizu não atende",
    );
    expect(resposta).not.toMatch(/em breve/i);
    const geral = FAQ_HOME.find((f) => f.q === "O Brizu é só para salões?")?.a ?? "";
    expect(geral).not.toMatch(FORA);
  });

  it("nenhuma outra resposta do FAQ promete academia, pilates ou curso", () => {
    const outras = [...FAQ_HOME, ...FAQ].filter(
      (f) => !f.q.startsWith("O Brizu serve para academia"),
    );
    for (const f of outras) expect(f.a, f.q).not.toMatch(FORA);
  });

  it("nenhum arquivo de src, public ou tests cita as imagens removidas", () => {
    const achados: string[] = [];
    const andar = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const caminho = `${dir}/${e.name}`;
        if (e.isDirectory()) {
          if (e.name !== "node_modules") andar(caminho);
        } else if (
          /\.(tsx?|css|txt|json|md|html)$/.test(e.name) &&
          !caminho.endsWith("vitrine-individual.test.ts")
        ) {
          if (
            /sobre-pilates|brizu\/(yoga|lutas|danca|cursos)\b/.test(readFileSync(caminho, "utf8"))
          )
            achados.push(caminho);
        }
      }
    };
    for (const d of ["src", "public", "tests"]) andar(d);
    expect(achados).toEqual([]);
  });

  it("as imagens dos cartões de fora e dos ramos removidos saíram; a do ramo que fica e a da massagem ficam", () => {
    for (const nome of ["yoga", "lutas", "sobre-pilates", "danca", "cursos"]) {
      expect(existsSync(`public/marketing/brizu/${nome}.webp`), nome).toBe(false);
    }
    for (const nome of ["pilates", "massagem"]) {
      expect(existsSync(`public/marketing/brizu/${nome}.webp`), nome).toBe(true);
    }
  });
});

describe("ramos Aulas e Cursos removidos do catálogo (a migração do banco os recusa)", () => {
  it("o catálogo tem 15 ramos, sem aulas nem cursos, e sem grupo de cursos", () => {
    expect(RAMO_IDS).toHaveLength(15);
    for (const id of ["aulas", "cursos"]) {
      expect(RAMO_IDS as readonly string[]).not.toContain(id);
      expect(RAMOS.map((r) => r.id as string)).not.toContain(id);
    }
    expect(RAMO_IDS).toContain("academia");
    expect(gruposParaEscolher().map((g) => g.id)).toEqual(["beleza", "estetica", "corpo"]);
    expect(gruposParaEscolher().flatMap((g) => g.ramos)).toHaveLength(15);
  });

  it("academia é Pilates e personal, fora da vitrine, com nome e descrição do que se atende", () => {
    const academia = RAMOS.find((r) => r.id === "academia")!;
    expect(academia.nome).toBe("Pilates e personal");
    expect(academia.descricao).toBe("Pilates, personal e treino individual com hora marcada");
    expect(ramoNaVitrine(academia)).toBe(false);
    expect(capaPadraoDaEmpresa(["academia"])).toBe("/marketing/brizu/pilates.webp");
  });

  it("id desconhecido (um ramo antigo) é ignorado, sem rótulo e com a capa geral", () => {
    expect(nomesDosRamos(["aulas"])).toBe("");
    expect(capaPadraoDaEmpresa(["cursos"])).toBe("/marketing/brizu/hero-900.webp");
  });

  it("as sugestões de serviço não trazem turma e não há chave para os ramos removidos", () => {
    expect(Object.keys(SERVICOS_SUGERIDOS).sort()).toEqual([...RAMO_IDS].sort());
    expect(sugestoesParaRamos(["aulas", "cursos"])).toEqual([]);
    const nomes = SERVICOS_SUGERIDOS.academia.map((x) => x.nome);
    expect(nomes).toContain("Pilates (aula individual)");
    for (const n of nomes) expect(n, n).not.toMatch(/turma|coletiv|avulsa|workshop|curso/i);
  });

  it("quem escolhe ramo usa EscolhaDeRamos, que lê por gruposParaEscolher, não pela lista inteira", () => {
    const LISTA_INTEIRA = /\bRAMOS\.filter|GRUPOS_RAMO\.map/;
    const escolha = ler("src/components/shop/escolha-de-ramos.tsx");
    expect(escolha).toContain("gruposParaEscolher(");
    expect(escolha).not.toMatch(LISTA_INTEIRA);
    for (const a of [
      "src/routes/_authenticated/comecar.tsx",
      "src/routes/_authenticated/platform.create-shop.tsx",
      "src/routes/_authenticated/platform.imports.tsx",
      "src/routes/ativar.$token.tsx",
      "src/routes/reivindicar.convite.$token.tsx",
      "src/components/shop/ramos-editor.tsx",
    ]) {
      const fonte = ler(a);
      expect(fonte, a).toContain("<EscolhaDeRamos");
      expect(fonte, a).not.toMatch(LISTA_INTEIRA);
    }
  });
});
