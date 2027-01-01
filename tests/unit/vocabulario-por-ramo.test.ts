/**
 * R62: cada ramo lê e ouve as palavras dele. Percorre os 15 ramos; a palavra própria de um ramo não aparece no
 * texto de outro, e o nome do estabelecimento sai como foi cadastrado.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  cancelamentoDeHorario,
  confirmacaoDeHorario,
  confirmacaoDeSerie,
  conviteParaAvaliar,
  avisoDeFaltaCobrada,
  pedidoDeAvaliacao,
  respostaDaAvaliacao,
} from "@/lib/atendimento/mensagens-whatsapp";
import { textoDoLembrete } from "@/lib/lembrete-texto";
import { RAMO_IDS, RAMOS, vocabularioDaEmpresa } from "@/lib/loja/ramos";
import { exemploDeServicos } from "@/lib/loja/servicos-sugeridos";
import { TEMAS_DO_BLOG } from "@/lib/sofia/sofia-content.server";
import { textoBaseDaSofia } from "@/lib/sofia/sofia-texto-base";
import { RAMOS_SEM_PALAVRA, palavrasDeOutroRamo } from "../support/palavras-dos-ramos";

const DADOS = {
  SHOP_NAME: "Studio X",
  SERVICES: "(serviços)",
  PROFESSIONALS: "(profissionais)",
  HOURS: "(horário)",
  AGENDA_SNAPSHOT: "(agenda)",
  SHOP_INFO: "(sobre)",
  TODAY: "02/12/2026",
  TODAY_WEEKDAY: "quarta-feira",
  NOW: "02/12/2026 10:00",
};
const FUSO = "America/Manaus";

describe("palavras do ramo", () => {
  it("todo ramo tem palavra na lista de conferência", () => {
    expect(RAMOS_SEM_PALAVRA).toEqual([]);
  });

  it("o lugar e a pessoa de cada ramo", () => {
    expect(
      Object.fromEntries(
        RAMO_IDS.map((id) => {
          const { lugar, pessoa } = vocabularioDaEmpresa([id]);
          return [id, `${lugar}, ${pessoa}`];
        }),
      ),
    ).toEqual({
      barbearia: "a barbearia, cliente",
      salao: "o salão, cliente",
      nails: "o espaço, cliente",
      cilios: "o estúdio, cliente",
      estetica: "o espaço, cliente",
      tattoo: "o estúdio, cliente",
      massagem: "o espaço, cliente",
      maquiagem: "o estúdio, cliente",
      depilacao: "o espaço, cliente",
      micro: "o estúdio, cliente",
      clinica: "a clínica, paciente",
      podologia: "o consultório, paciente",
      bronze: "o espaço, cliente",
      academia: "a academia, aluno",
      holistico: "o espaço, cliente",
    });
  });

  it("mais de um ramo: a palavra que serve a todos, ou a neutra", () => {
    const neutro = { lugar: "o estabelecimento", pessoa: "cliente" };
    expect(vocabularioDaEmpresa(["barbearia", "salao"])).toEqual(neutro);
    expect(vocabularioDaEmpresa(["cilios", "micro"])).toEqual({
      lugar: "o estúdio",
      pessoa: "cliente",
    });
    expect(vocabularioDaEmpresa(["clinica", "podologia"])).toEqual({
      ...neutro,
      pessoa: "paciente",
    });
    expect(vocabularioDaEmpresa(["clinica", "salao"])).toEqual(neutro);
    for (const vazio of [null, undefined, [], ["padaria"]])
      expect(vocabularioDaEmpresa(vazio)).toEqual(neutro);
  });
});

describe("texto da Sofia", () => {
  it.each(RAMO_IDS)("%s: só palavras dele, e nenhuma marca sobra", (id) => {
    const texto = textoBaseDaSofia(null, [id], FUSO, DADOS);
    const { lugar, pessoa } = vocabularioDaEmpresa([id]);
    expect(palavrasDeOutroRamo(texto, [id])).toEqual([]);
    expect(texto).toContain(`Sobre ${lugar}:`);
    expect(texto).toContain(`diga "${lugar}"; de quem é atendido, "${pessoa}"`);
    expect(texto).toContain(`Fuso: ${FUSO}.`);
    expect(texto).not.toMatch(/\{[A-Z_]+\}/);
  });

  it.each(RAMO_IDS)("%s: o nome sai como foi cadastrado, mesmo com palavra de outro ramo", (id) => {
    for (const nome of [
      "Barbearia do Zé",
      "BARBEARIA & Salão da Ana",
      "Espaço Clínica Navalha",
      "O estabelecimento",
      "Sobre a barbearia:",
      "America/Sao_Paulo Hair",
      "$& $1 {LUGAR}",
    ]) {
      const texto = textoBaseDaSofia(null, [id], FUSO, { ...DADOS, SHOP_NAME: nome });
      expect(texto).toContain(`Você é a Sofia, recepcionista de ${nome}. Fala`);
    }
  });

  it("serviço, profissional e endereço também não são trocados", () => {
    const texto = textoBaseDaSofia(null, ["salao"], FUSO, {
      ...DADOS,
      SERVICES: "Barba na barbearia {HOURS}",
      PROFESSIONALS: "Barbearia Ramos",
      SHOP_INFO: "Rua da Barbearia, 10",
    });
    for (const dado of ["Barba na barbearia {HOURS}", "Barbearia Ramos", "Rua da Barbearia, 10"])
      expect(texto).toContain(dado);
  });

  it("texto personalizado: troca só o título antigo; o que foi escrito de propósito fica", () => {
    const proprio =
      "Atende na {SHOP_NAME}, a barbearia do bairro.\nSobre a barbearia:\n{SHOP_INFO}\nSobre a barbearia:";
    expect(
      textoBaseDaSofia(proprio, ["salao"], FUSO, { ...DADOS, SHOP_NAME: "Barbearia do Zé" }),
    ).toBe(
      "Atende na Barbearia do Zé, a barbearia do bairro.\nSobre o salão:\n(sobre)\nSobre o salão:",
    );
  });
});

describe("mensagens ao cliente", () => {
  const todas = (loja: string | null) => [
    confirmacaoDeHorario({ loja, quando: "10/12" }),
    confirmacaoDeSerie({ loja, datas: [] }),
    confirmacaoDeSerie({ loja, datas: ["10/12"] }),
    confirmacaoDeSerie({ loja, datas: ["10/12", "17/12"] }),
    cancelamentoDeHorario({ loja }),
    avisoDeFaltaCobrada({ loja, valor: 50 }),
    pedidoDeAvaliacao({ loja }),
    respostaDaAvaliacao({ loja, resposta: "Oi" }),
    conviteParaAvaliar({ loja }),
    textoDoLembrete({
      cliente: null,
      loja: { name: loja },
      quando: "amanhã",
      dataHora: "10/12",
      temConta: false,
      origem: null,
    }),
  ];

  it("servem a todos os ramos: nenhuma palavra de ramo, com ou sem o nome", () => {
    for (const loja of ["Studio X", null])
      for (const texto of todas(loja)) expect(palavrasDeOutroRamo(texto, [])).toEqual([]);
  });

  it("o nome sai inteiro e sem artigo antes: pode ser masculino ou feminino", () => {
    for (const texto of todas("Salão da Ana")) {
      expect(texto).toContain("Salão da Ana");
      expect(texto).not.toMatch(/\b[nd]?[ao] Salão da Ana/i);
    }
  });

  it("sem nome, fala do estabelecimento, e não de empresa", () => {
    for (const texto of todas(null)) {
      expect(texto).toMatch(/estabelecimento/i);
      expect(texto).not.toMatch(/empresa/i);
    }
  });
});

describe("painel", () => {
  it("o exemplo de serviço é do ramo principal", () => {
    expect(exemploDeServicos(["nails"])).toBe("Ex.: Manicure, Pedicure");
    expect(exemploDeServicos(["salao", "barbearia"])).toBe("Ex.: Corte feminino, Escova");
    for (const id of RAMO_IDS) {
      expect(exemploDeServicos([id])).toMatch(/^Ex\.: .+, .+/);
      expect(palavrasDeOutroRamo(exemploDeServicos([id])!, [id])).toEqual([]);
    }
    for (const vazio of [null, undefined, [], ["padaria"]])
      expect(exemploDeServicos(vazio)).toBeUndefined();
  });

  /** Telas que citam ramos de propósito. */
  const CITA_RAMOS: Record<string, string> = {
    "components/marketing/vitrine-sistema.tsx":
      "demonstração do site, com estabelecimento inventado",
    "components/marketing/carrossel-da-home.tsx": "topo da home: apresenta os ramos atendidos",
    "components/public/public-footer.tsx": "lista os ramos atendidos",
    "routes/_authenticated/admin/configuracoes.tsx": "lista os ramos do cadastro",
    "routes/_authenticated/admin/equipamentos.tsx": "cadeira é equipamento de qualquer ramo",
    "routes/_authenticated/platform.index.tsx": "descreve os ramos à administração da plataforma",
  };

  it("nenhuma palavra de ramo fixa nas telas e nos componentes, e a lista não tem sobra", () => {
    const raiz = join(__dirname, "../../src");
    const arquivos = [
      "components",
      "routes/_authenticated",
      "lib/atendimento",
      "lib/avisos",
    ].flatMap((pasta) =>
      readdirSync(join(raiz, pasta), { recursive: true, encoding: "utf8" })
        .filter((a) => /\.tsx?$/.test(a))
        .map((a) => `${pasta}/${a.replaceAll("\\", "/")}`),
    );
    expect(arquivos.length).toBeGreaterThan(300);
    const achados = arquivos.flatMap((arquivo) => {
      const texto = readFileSync(join(raiz, arquivo), "utf8");
      if (palavrasDeOutroRamo(texto, []).length === 0) return [];
      const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
      const palavras: string[] = [];
      const visitar = (no: ts.Node): void => {
        if (ts.isStringLiteralLike(no) || ts.isTemplateLiteralToken(no) || ts.isJsxText(no)) {
          // endereço, identificador e nome de campo não são texto lido por ninguém
          if (ts.isJsxText(no) || /\s|^\p{Lu}/u.test(no.text.trim()))
            palavras.push(...palavrasDeOutroRamo(no.text, []));
        }
        ts.forEachChild(no, visitar);
      };
      visitar(fonte);
      return palavras.map((p) => `${arquivo}: ${p}`);
    });
    expect(achados.filter((a) => !(a.split(": ")[0]! in CITA_RAMOS))).toEqual([]);
    const usados = new Set(achados.map((a) => a.split(": ")[0]!));
    expect(Object.keys(CITA_RAMOS).filter((a) => !usados.has(a))).toEqual([]);
  });
});

describe("temas do blog", () => {
  it("um por ramo, e os demais servem a todos", () => {
    const doRamo = (nome: string) => TEMAS_DO_BLOG.filter((t) => t.startsWith(`${nome}: `));
    for (const r of RAMOS) expect(doRamo(r.nome), r.id).toHaveLength(1);
    const deRamos = new Set(RAMOS.flatMap((r) => doRamo(r.nome)));
    const gerais = TEMAS_DO_BLOG.filter((t) => !deRamos.has(t));
    expect(gerais.length).toBeGreaterThan(0);
    for (const tema of gerais) expect(palavrasDeOutroRamo(tema, []), tema).toEqual([]);
  });
});

describe("promessa que o estabelecimento não fez", () => {
  it("nenhum texto do sistema traz desconto em número", () => {
    const raiz = join(__dirname, "../../src");
    const arquivos = readdirSync(raiz, { recursive: true, encoding: "utf8" }).filter((a) =>
      /\.tsx?$/.test(a),
    );
    expect(arquivos.length).toBeGreaterThan(500);
    const promessas = arquivos.filter((a) =>
      /\d ?% ?(off\b|de desconto)|desconto de (R\$ ?)?\d|R\$ ?[\d.,]+ de desconto/i.test(
        readFileSync(join(raiz, a), "utf8"),
      ),
    );
    expect(promessas).toEqual([]);
  });
});
