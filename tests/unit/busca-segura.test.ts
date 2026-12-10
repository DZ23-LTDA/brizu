import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  filtroContemTexto,
  pareceTelefone,
  temLetraOuNumero,
  termoDeBuscaSeguro,
  termoDeEmailSeguro,
  valorEntreAspas,
} from "@/lib/busca-segura";

/**
 * Lê um `.or()` gerado e devolve as condições de topo, respeitando aspas e
 * parênteses como o PostgREST faz. Se a entrada da pessoa conseguisse fechar
 * as aspas ou abrir uma condição nova, a contagem ou as colunas mudariam.
 */
function condicoesDeTopo(filtro: string): string[] {
  const partes: string[] = [];
  let atual = "";
  let dentroDeAspas = false;
  let nivel = 0;
  for (let i = 0; i < filtro.length; i++) {
    const c = filtro[i]!;
    if (dentroDeAspas) {
      atual += c;
      if (c === "\\") {
        atual += filtro[++i] ?? "";
      } else if (c === '"') dentroDeAspas = false;
      continue;
    }
    if (c === '"') dentroDeAspas = true;
    else if (c === "(") nivel++;
    else if (c === ")") nivel--;
    if (c === "," && nivel === 0) {
      partes.push(atual);
      atual = "";
    } else atual += c;
  }
  partes.push(atual);
  expect(dentroDeAspas, "aspas abertas no fim do filtro").toBe(false);
  expect(nivel, "parênteses desbalanceados").toBe(0);
  return partes;
}

// os caracteres que mudam a sintaxe do PostgREST (pedido do orquestrador, F24)
const HOSTIS = [
  "ana,status.eq.x",
  "ana)or(name.ilike.*",
  "ana.b",
  'ana"b',
  "100%",
  "ana_b",
  "ana\\b",
  '",id.neq.0,name.ilike."',
  "(61) 99999-8888",
];

describe("valorEntreAspas (F24)", () => {
  it("escapa aspas e barra invertida e deixa vírgula, ponto e parênteses como texto", () => {
    expect(valorEntreAspas("a,b.(c)")).toBe('"a,b.(c)"');
    expect(valorEntreAspas('a"b')).toBe('"a\\"b"');
    expect(valorEntreAspas("a\\b")).toBe('"a\\\\b"');
    expect(valorEntreAspas('\\"')).toBe('"\\\\\\""');
  });

  it("nenhum valor consegue fechar as aspas e criar outra condição", () => {
    for (const v of [...HOSTIS, '"', '\\"', '\\\\"']) {
      const filtro = `name.eq.${valorEntreAspas(v)}`;
      expect(condicoesDeTopo(filtro)).toEqual([filtro]);
    }
  });
});

describe("termoDeEmailSeguro (F24)", () => {
  it("mantém o que um e-mail tem e tira aspas, vírgula, parênteses, % e barra", () => {
    expect(termoDeEmailSeguro("Ana.B_c+1@x-y.com")).toBe("Ana.B_c+1@x-y.com");
    expect(termoDeEmailSeguro('a,b(c)"%\\ d')).toBe("abcd");
  });
});

describe("filtroContemTexto (F24)", () => {
  it("cada coluna vira uma condição ilike entre aspas", () => {
    expect(filtroContemTexto("Ana", ["name", "phone"])).toBe(
      'name.ilike."%Ana%",phone.ilike."%Ana%"',
    );
  });

  it("com vírgula, parênteses, ponto, aspas, %, _ e barra: só as condições previstas", () => {
    for (const entrada of HOSTIS) {
      const filtro = filtroContemTexto(entrada, ["name", "phone"], { colunaTelefone: "phone" });
      if (filtro === null) continue;
      const condicoes = condicoesDeTopo(filtro);
      expect(condicoes.length).toBeGreaterThanOrEqual(1);
      // termo e dígitos em nome e telefone: no máximo 4
      expect(condicoes.length).toBeLessThanOrEqual(4);
      for (const c of condicoes) expect(c).toMatch(/^(name|phone)\.ilike\."%[^"\\%_,()*]*%"$/);
    }
  });

  it("telefone: também procura só os dígitos digitados", () => {
    expect(filtroContemTexto("+55 61 99999-8888", ["name"], { colunaTelefone: "phone" })).toBe(
      'name.ilike."%+55 61 99999-8888%",phone.ilike."%5561999998888%"',
    );
  });

  it("CNPJ colado com máscara: os dígitos entram como variante a mais", () => {
    expect(filtroContemTexto("12.345.678/0001-90", ["name", "cnpj"])).toBe(
      'name.ilike."%123456780001-90%",cnpj.ilike."%123456780001-90%",' +
        'name.ilike."%12345678000190%",cnpj.ilike."%12345678000190%"',
    );
  });

  it("telefone com máscara continua procurando na coluna de telefone", () => {
    expect(filtroContemTexto("(61) 99999-8888", ["name"], { colunaTelefone: "phone" })).toBe(
      'name.ilike."%61 99999-8888%",name.ilike."%61999998888%",phone.ilike."%61999998888%"',
    );
    // com a coluna de telefone entre as colunas, a condição não se repete
    expect(
      filtroContemTexto("(61) 99999-8888", ["name", "phone"], { colunaTelefone: "phone" }),
    ).toBe(
      'name.ilike."%61 99999-8888%",phone.ilike."%61 99999-8888%",' +
        'name.ilike."%61999998888%",phone.ilike."%61999998888%"',
    );
  });

  it("número curto não é documento, e dígitos não são cortados", () => {
    // "12.345" e "1.5": poucos dígitos, sem variante de dígitos
    expect(filtroContemTexto("12.345", ["name"])).toBe('name.ilike."%12345%"');
    expect(filtroContemTexto("1.5", ["name"])).toBe('name.ilike."%15%"');
    // mais de 20 dígitos: nem documento nem telefone (sem corte silencioso)
    const longo = "123456789012345678901";
    expect(filtroContemTexto(longo, ["name"], { colunaTelefone: "phone" })).toBe(
      `name.ilike."%${longo}%"`,
    );
  });

  it("texto comum continua sem pontuação (regra segura)", () => {
    expect(filtroContemTexto("Silva, João", ["name"])).toBe('name.ilike."%Silva João%"');
  });

  it("sem nada para buscar, não filtra", () => {
    expect(filtroContemTexto('",()%_\\', ["name"])).toBeNull();
    expect(filtroContemTexto("", ["name"])).toBeNull();
    // só sinais permitidos ("+", "-", "'") também não é busca
    expect(filtroContemTexto("+-'", ["name"])).toBeNull();
  });
});

describe("pareceTelefone e temLetraOuNumero (F24)", () => {
  it("telefone: só dígitos e sinais de número, com 2+ dígitos", () => {
    expect(pareceTelefone("(61) 99999-8888")).toBe(true);
    expect(pareceTelefone("+55 61 99999.8888")).toBe(true);
    expect(pareceTelefone("Cliente 123456789")).toBe(false);
    expect(pareceTelefone("ana")).toBe(false);
    expect(pareceTelefone("-")).toBe(false);
  });

  it("letra ou número: símbolo sozinho não conta", () => {
    expect(temLetraOuNumero("_")).toBe(false);
    expect(temLetraOuNumero("%()")).toBe(false);
    expect(temLetraOuNumero("Á")).toBe(true);
    expect(temLetraOuNumero("7")).toBe(true);
  });
});

describe("todo .or() com texto da pessoa passa pelo helper (F24)", () => {
  const ler = (f: string) => readFileSync(f, "utf8");

  it("paleta de busca: clientes e conversas", () => {
    const src = ler("src/components/command-palette.tsx");
    expect(src).toContain('filtroContemTexto(query, ["name", "phone"])');
    expect(src).toContain('filtroContemTexto(query, ["contact_name", "phone"])');
    expect(src).not.toMatch(/\.or\(`[^`]*\$\{term\}/);
  });

  it("busca de clientes do núcleo (nome, e-mail e telefone)", () => {
    const src = ler("src/lib/customers-core.functions.ts");
    expect(src).toContain("termoDeBuscaSeguro(data.query)");
    expect(src).toContain("termoDeEmailSeguro(data.query)");
    expect(src).not.toMatch(/\.or\(`[^`]*\$\{term\}/);
    // "Cliente 123456789" não vira telefone; "_" sozinho não vira curinga de e-mail
    expect(src).toContain("if (pareceTelefone(data.query) && phone.length >= 9)");
    expect(src).toContain("if (email && temLetraOuNumero(email))");
  });

  it("centro da plataforma (nome, slug e CNPJ)", () => {
    const src = ler("src/lib/platform-centers.functions.ts");
    expect(src).toContain('filtroContemTexto(data.search, ["name", "slug", "cnpj"])');
    expect(src).not.toMatch(/\$\{data\.search\}/);
    // busca só com símbolos: nenhum resultado, não a lista inteira
    expect(src).toContain("if (data.search?.trim() && !filtroBusca) return { items: [] };");
  });

  it("importação do marketplace: valores do arquivo entre aspas escapadas", () => {
    const src = ler("src/lib/marketplace-import.functions.ts");
    expect(src).toContain("sourceUrls.map(valorEntreAspas)");
    expect(src).toContain("cnpjs.map(valorEntreAspas)");
  });
});

/* AppSec item 11: termo de busca no filtro textual do PostgREST. */
describe("termoDeBuscaSeguro", () => {
  it("mantém nomes com acento, números de telefone e espaços", () => {
    expect(termoDeBuscaSeguro("  Salão  da Ana  ")).toBe("Salão da Ana");
    expect(termoDeBuscaSeguro("+55 11 91234-5678")).toBe("+55 11 91234-5678");
    expect(termoDeBuscaSeguro("Studio D'Ávila")).toBe("Studio D'Ávila");
  });

  it("remove tudo o que muda a sintaxe do filtro", () => {
    expect(termoDeBuscaSeguro("a,status.eq.x")).toBe("astatuseqx");
    expect(termoDeBuscaSeguro("x)or(name.ilike.*")).toBe("xornameilike");
    expect(termoDeBuscaSeguro('"%_\\/;')).toBe("");
  });

  it("limita o tamanho", () => {
    expect(termoDeBuscaSeguro("a".repeat(200))).toHaveLength(80);
  });

  it("o pré-cadastro usa o termo seguro no filtro .or()", () => {
    const src = readFileSync("src/lib/pre-registration.server.ts", "utf8");
    expect(src).toMatch(/termoDeBuscaSeguro\(data\.search/);
    expect(src).not.toMatch(/data\.search\.replace\(/);
  });
});
