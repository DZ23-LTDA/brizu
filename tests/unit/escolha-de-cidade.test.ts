import { describe, expect, it } from "vitest";
import { agruparCidades } from "@/lib/marketplace/cidades-do-catalogo";
import {
  MAXIMO_DE_ATALHOS,
  atalhosDeCidade,
  buscaDaHome,
  cidadesComONome,
  cidadesDoEstado,
  ehSiglaDeEstado,
  estadosComCidade,
  lerCidadeDigitada,
  modoDaBusca,
  paginasDeCidade,
} from "@/lib/marketplace/escolha-de-cidade";

const linha = (uf: string, cidade: string, perfis = 1) => ({ uf, cidade, perfis });
const CIDADES = agruparCidades([
  linha("SP", "Campinas", 5),
  linha("GO", "Campinas", 2),
  linha("SP", "São Paulo", 9),
  linha("SP", "Americana", 1),
  linha("DF", "Brasília", 3),
]);

describe("escolha de cidade: o que a URL pede", () => {
  it("só estado + cidade consulta a lista; o resto pergunta onde", () => {
    expect(modoDaBusca({ uf: "SP", cidade: "Campinas" })).toBe("lista");
    expect(modoDaBusca({ uf: "sp", cidade: " campinas " })).toBe("lista");
    expect(modoDaBusca({ uf: "SP", cidade: "" })).toBe("estado");
    expect(modoDaBusca({ uf: "", cidade: "Campinas" })).toBe("cidade-sem-estado");
    expect(modoDaBusca({ uf: "", cidade: "" })).toBe("escolha");
    expect(modoDaBusca({ uf: "", cidade: "   " })).toBe("escolha");
  });

  it("estado que não existe conta como ausente (nunca vira busca só por cidade no banco)", () => {
    expect(modoDaBusca({ uf: "ZZ", cidade: "Campinas" })).toBe("cidade-sem-estado");
    expect(modoDaBusca({ uf: "S", cidade: "" })).toBe("escolha");
    expect(modoDaBusca({ uf: "SPX", cidade: "" })).toBe("escolha");
  });

  it("reconhece as 27 siglas e nada além delas", () => {
    const siglas =
      "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO";
    for (const uf of siglas.split(" ")) {
      expect(ehSiglaDeEstado(uf), uf).toBe(true);
      expect(ehSiglaDeEstado(uf.toLowerCase()), uf).toBe(true);
    }
    for (const nao of ["", "S", "ZZ", "BR", "SPA", "S1", "de"]) {
      expect(ehSiglaDeEstado(nao), nao).toBe(false);
    }
  });
});

describe("escolha de cidade: o que a pessoa digitou", () => {
  it.each([
    ["Campinas, SP", "Campinas", "SP"],
    ["Campinas,sp", "Campinas", "SP"],
    ["Campinas - SP", "Campinas", "SP"],
    ["Campinas/SP", "Campinas", "SP"],
    ["Campinas / sp", "Campinas", "SP"],
    ["Campinas SP", "Campinas", "SP"],
    ["  São  João  del-Rei ,  MG ", "São João del-Rei", "MG"],
    ["Santa Bárbara d'Oeste, SP", "Santa Bárbara d'Oeste", "SP"],
    ["Rio de Janeiro RJ", "Rio de Janeiro", "RJ"],
  ])("[%s] vira cidade [%s] e estado [%s]", (texto, cidade, uf) => {
    expect(lerCidadeDigitada(texto)).toEqual({ cidade, uf });
  });

  it.each([
    ["Campinas", "Campinas"],
    ["Rio de Janeiro", "Rio de Janeiro"],
    ["Porto Velho", "Porto Velho"],
    ["Belém do Pará", "Belém do Pará"],
    ["Mogi-Guaçu", "Mogi-Guaçu"],
    ["Campinas,", "Campinas"],
    ["Campinas, ", "Campinas"],
    ["Campinas, S", "Campinas"],
    ["Campinas/s", "Campinas"],
    ["Xis, ZZ", "Xis, ZZ"],
    ["Conceição do Pará", "Conceição do Pará"],
    ["Santo Antônio de Jesus", "Santo Antônio de Jesus"],
    ["SP", "SP"],
  ])("[%s] não tem estado reconhecível: fica o nome inteiro", (texto, cidade) => {
    expect(lerCidadeDigitada(texto)).toEqual({ cidade, uf: null });
  });

  it("palavra de duas letras que é sigla no fim do nome é lida como estado (limite conhecido)", () => {
    // o uso desejado é "Passa e Fica RN"; um nome que terminasse numa palavra de duas letras
    // igual a uma sigla seria cortado. Quem quer o nome inteiro escolhe a sugestão da lista.
    expect(lerCidadeDigitada("Passa e Fica RN")).toEqual({ cidade: "Passa e Fica", uf: "RN" });
    expect(lerCidadeDigitada("Ponta do Se")).toEqual({ cidade: "Ponta do", uf: "SE" });
  });

  it("vazio, só espaços ou só separador não é cidade", () => {
    expect(lerCidadeDigitada("")).toBeNull();
    expect(lerCidadeDigitada("   ")).toBeNull();
    expect(lerCidadeDigitada(" , ")).toBeNull();
  });
});

describe("escolha de cidade: atalhos, estados e nomes repetidos", () => {
  it("atalhos: as cidades com mais perfis primeiro, só sigla e nome, no máximo 8", () => {
    expect(atalhosDeCidade(CIDADES)).toEqual([
      { uf: "SP", cidade: "São Paulo" },
      { uf: "SP", cidade: "Campinas" },
      { uf: "DF", cidade: "Brasília" },
      { uf: "GO", cidade: "Campinas" },
      { uf: "SP", cidade: "Americana" },
    ]);
    const muitas = agruparCidades(
      Array.from({ length: 20 }, (_, i) => linha("SP", `Vila ${String(i).padStart(2, "0")}`)),
    );
    expect(atalhosDeCidade(muitas)).toHaveLength(MAXIMO_DE_ATALHOS);
    expect(MAXIMO_DE_ATALHOS).toBe(8);
  });

  it("estados com cidade, em ordem de sigla, sem repetir", () => {
    expect(estadosComCidade(CIDADES)).toEqual(["DF", "GO", "SP"]);
    expect(estadosComCidade([])).toEqual([]);
  });

  it("cidades de um estado em ordem alfabética, sem acento na comparação", () => {
    expect(cidadesDoEstado(CIDADES, "sp")).toEqual([
      { uf: "SP", cidade: "Americana" },
      { uf: "SP", cidade: "Campinas" },
      { uf: "SP", cidade: "São Paulo" },
    ]);
    expect(cidadesDoEstado(CIDADES, "RJ")).toEqual([]);
  });

  it("cidade sem estado: uma, várias ou nenhuma com o mesmo nome", () => {
    expect(cidadesComONome(CIDADES, "brasilia")).toEqual([{ uf: "DF", cidade: "Brasília" }]);
    expect(cidadesComONome(CIDADES, " CAMPINAS ")).toEqual([
      { uf: "GO", cidade: "Campinas" },
      { uf: "SP", cidade: "Campinas" },
    ]);
    expect(cidadesComONome(CIDADES, "Xis")).toEqual([]);
    expect(cidadesComONome(CIDADES, "  ")).toEqual([]);
    // só o nome inteiro casa (igual ao banco): começo do nome não basta
    expect(cidadesComONome(CIDADES, "Camp")).toEqual([]);
  });
});

describe("formulário da home: termo e lugar separados", () => {
  it.each([
    ["corte", "Campinas, SP", { q: "corte", uf: "SP", cidade: "Campinas" }],
    ["", " campinas - sp ", { uf: "SP", cidade: "campinas" }],
    ["", "Campinas", { cidade: "Campinas" }],
    ["", "Rio de Janeiro", { cidade: "Rio de Janeiro" }],
    ["", "sp", { uf: "SP" }],
    ["", "Campinas, ZZ", { cidade: "Campinas, ZZ" }],
    [" corte ", "", { q: "corte" }],
    ["", "  ", {}],
  ])("%j em %j", (termo, onde, esperado) => {
    expect(buscaDaHome(termo, onde)).toEqual(esperado);
  });
});

describe("páginas de cidade que valem um link", () => {
  it("só cidade com o mínimo de lojas do índice, as maiores primeiro, sem número", () => {
    const lojas = agruparCidades([
      linha("SP", "Campinas", 3),
      linha("DF", "Brasília", 7),
      linha("GO", "Campinas", 2),
    ]);
    expect(paginasDeCidade(lojas)).toEqual([
      { uf: "DF", cidade: "Brasília", caminho: "/buscar/df/brasilia" },
      { uf: "SP", cidade: "Campinas", caminho: "/buscar/sp/campinas" },
    ]);
  });

  it("grafias com o mesmo endereço contam juntas e viram um link só", () => {
    const lojas = agruparCidades([
      linha("SP", "Mogi-Guaçu", 2),
      linha("SP", "Mogi Guaçu", 1),
      linha("SP", "---", 9),
    ]);
    expect(paginasDeCidade(lojas)).toEqual([
      { uf: "SP", cidade: "Mogi-Guaçu", caminho: "/buscar/sp/mogi-guacu" },
    ]);
  });

  it("no máximo MAXIMO_DE_ATALHOS links", () => {
    const muitas = agruparCidades(
      Array.from({ length: 20 }, (_, i) => linha("SP", `Cidade ${String(i)}`, 3)),
    );
    expect(paginasDeCidade(muitas)).toHaveLength(MAXIMO_DE_ATALHOS);
  });
});
