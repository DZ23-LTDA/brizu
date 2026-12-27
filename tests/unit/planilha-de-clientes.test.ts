/**
 * A planilha de clientes lida no navegador (20261124003325). Só dados sintéticos.
 */
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import {
  ERRO_ARQUIVO_GRANDE,
  ERRO_FORMATO,
  ERRO_ILEGIVEL,
  ERRO_LINHAS_DEMAIS,
  ERRO_PLANILHA_VAZIA,
  avisoDeAspas,
  lerPlanilha,
  linhasParaImportar,
  modeloDaPlanilha,
} from "@/lib/clientes/planilha-de-clientes";
import { gerarCsv } from "@/lib/comum/csv";

const arquivo = (conteudo: BlobPart, nome = "clientes.csv") => new File([conteudo], nome);
async function linhas(f: File) {
  const p = await lerPlanilha(f);
  return linhasParaImportar(p, p.colunas);
}
/** O texto nos bytes do Windows-1252 (nas letras do português são os mesmos do código do caractere). */
const windows1252 = (texto: string) => Uint8Array.from(texto, (c) => c.charCodeAt(0));

const JOAO = {
  linha: 2,
  nome: "João Conceição",
  telefone: "(11) 98765-4321",
  email: "joao@teste.invalid",
  aniversario: "1990-03-05",
};

describe("CSV", () => {
  for (const separador of [";", ","]) {
    const texto = [
      ["Nome", "Telefone", "E-mail", "Aniversário"].join(separador),
      ["João Conceição", "(11) 98765-4321", "joao@teste.invalid", "05/03/1990"].join(separador),
    ].join("\r\n");
    it(`separador "${separador}", em UTF-8, com e sem BOM, e em Windows-1252`, async () => {
      for (const conteudo of [texto, `\uFEFF${texto}`, windows1252(texto)]) {
        expect(await linhas(arquivo(conteudo))).toEqual([JOAO]);
      }
    });
  }

  it("vírgula dentro do texto não vira separador quando o arquivo usa ponto e vírgula", async () => {
    const lidas = await linhas(
      arquivo('Nome, apelido;Celular\n"Ana, a ruiva";11987654321\n', "x.csv"),
    );
    // "Nome, apelido" não é um título conhecido: a pessoa escolhe a coluna, e o telefone já veio certo
    expect(lidas).toHaveLength(1);
    expect(lidas[0]).toMatchObject({ telefone: "11987654321" });
    const [tab] = await linhas(arquivo("Nome\tCelular\nAna\t11987654321\n"));
    expect(tab).toMatchObject({ nome: "Ana", telefone: "11987654321" });
  });

  it("aspa que não fecha não engole clientes calada: diz a linha", async () => {
    const texto = 'Nome;Telefone\nAna;11987654321\n"Bia;11987654322\nCaio;11987654323\n';
    await expect(lerPlanilha(arquivo(texto))).rejects.toThrow(avisoDeAspas(3));
  });

  it("o número da linha é o da planilha, mesmo com linhas em branco no meio", async () => {
    const lidas = await linhas(arquivo("Nome;Celular\nAna;11987654321\n;\n\nBia;11987654322\n"));
    expect(lidas.map((l) => [l.linha, l.nome])).toEqual([
      [2, "Ana"],
      [5, "Bia"],
    ]);
  });

  it("sem linha de títulos, a primeira linha também é cliente e a pessoa escolhe as colunas", async () => {
    const p = await lerPlanilha(arquivo("Ana;11987654321\nBia;11987654322\n"));
    expect(p.linhas).toHaveLength(2);
    expect(p.colunas).toEqual({ nome: null, telefone: null, email: null, aniversario: null });
    expect(p.titulos).toEqual(["Coluna 1 (Ana)", "Coluna 2 (11987654321)"]);
  });

  it("coluna de saúde e observação não saem da planilha", async () => {
    const lidas = await linhas(
      arquivo("Nome;Telefone;Alergias;Observação\nAna;11987654321;dipirona;segredo\n"),
    );
    expect(JSON.stringify(lidas)).not.toMatch(/dipirona|segredo/);
  });

  it("o que o nosso CSV protegeu volta como era, e o telefone estrangeiro continua estrangeiro", async () => {
    const csv = gerarCsv([
      ["Nome", "Telefone"],
      ["=1+1", "+7 999 123 4567"],
    ]);
    expect(csv).toContain("'=1+1");
    const [l] = await linhas(arquivo(csv));
    expect(l).toMatchObject({ nome: "=1+1", telefone: "+7 999 123 4567" });
  });
});

describe("aniversário", () => {
  it.each([
    ["5/3/1990", "1990-03-05"],
    ["05-03-1990", "1990-03-05"],
    ["1990-03-05", "1990-03-05"],
    ["29/02", "1904-02-29"],
    ["", ""],
    // o que não é data segue para o banco recusar com o motivo
    ["31/02/1990", "1990-02-31"],
    ["05/03/90", "05/03/90"],
    ["março", "março"],
  ])("%j vira %j", async (valor, esperado) => {
    const [l] = await linhas(arquivo(`Nome;Telefone;Nascimento\nAna;11987654321;${valor}\n`));
    expect(l!.aniversario).toBe(esperado);
  });
});

describe("Excel", () => {
  const xlsx = (aba: XLSX.WorkSheet) => {
    const livro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(livro, aba, "Clientes");
    return arquivo(XLSX.write(livro, { type: "array", bookType: "xlsx" }) as ArrayBuffer, "c.xlsx");
  };

  it("telefone guardado como número sai inteiro, e a data sai no dia certo", async () => {
    const aba = XLSX.utils.aoa_to_sheet([
      ["Nome", "Telefone", "Aniversário"],
      ["Ana", 5511987654321, null],
    ]);
    aba["C2"] = { t: "n", v: 32937, z: "dd/mm/yyyy" }; // 05/03/1990
    aba["!ref"] = "A1:C2";
    expect(await linhas(xlsx(aba))).toEqual([
      { linha: 2, nome: "Ana", telefone: "5511987654321", email: "", aniversario: "1990-03-05" },
    ]);
  });

  it("planilha com o calendário de 1904 traz o aniversário no dia certo", async () => {
    const aba = XLSX.utils.aoa_to_sheet([["Nome", "Telefone", "Aniversário"]]);
    XLSX.utils.sheet_add_aoa(aba, [["Ana", "11987654321", null]], { origin: "A2" });
    aba["C2"] = { t: "n", v: 32937 - 1462, z: "dd/mm/yyyy" }; // 05/03/1990
    aba["!ref"] = "A1:C2";
    const livro = XLSX.utils.book_new();
    livro.Workbook = { WBProps: { date1904: true } };
    XLSX.utils.book_append_sheet(livro, aba, "Clientes");
    const bytes = XLSX.write(livro, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    expect((await linhas(arquivo(bytes, "c.xlsx")))[0]!.aniversario).toBe("1990-03-05");
  });

  it("fórmula não é executada nem lida: vale o resultado guardado", async () => {
    const aba = XLSX.utils.aoa_to_sheet([
      ["Nome", "Telefone"],
      ["x", "11987654321"],
    ]);
    aba["A2"] = { t: "s", v: "Ana", f: 'HYPERLINK("http://x.invalid","Ana")' };
    const lidas = await linhas(xlsx(aba));
    expect(lidas[0]!.nome).toBe("Ana");
    expect(JSON.stringify(lidas)).not.toContain("HYPERLINK");
  });

  it("tabela que começa mais abaixo mantém o número da linha", async () => {
    const aba = XLSX.utils.sheet_add_aoa(
      {},
      [
        ["Nome", "Telefone"],
        ["Ana", "11987654321"],
      ],
      { origin: "B4" },
    );
    expect((await linhas(xlsx(aba)))[0]).toMatchObject({ linha: 5, nome: "Ana" });
  });
});

describe("limites e arquivos ruins", () => {
  const muitos = (n: number) =>
    `Nome;Telefone\n${Array.from({ length: n }, (_, i) => `C${i};119${String(i).padStart(8, "0")}`).join("\n")}`;

  it("2.000 clientes passam; 2.001 não", async () => {
    expect(await linhas(arquivo(muitos(2000)))).toHaveLength(2000);
    await expect(lerPlanilha(arquivo(muitos(2001)))).rejects.toThrow(ERRO_LINHAS_DEMAIS);
  });

  it.each([
    ["vazio", arquivo(""), ERRO_PLANILHA_VAZIA],
    ["só títulos", arquivo("Nome;Telefone\n"), ERRO_PLANILHA_VAZIA],
    ["o modelo sem preencher", arquivo(modeloDaPlanilha()), ERRO_PLANILHA_VAZIA],
    ["mais de 2 MB", arquivo(new Uint8Array(2 * 1024 * 1024 + 1)), ERRO_ARQUIVO_GRANDE],
    ["outro tipo", arquivo("x", "clientes.pdf"), ERRO_FORMATO],
    ["Excel quebrado", arquivo("PK\u0003\u0004 lixo", "clientes.xlsx"), ERRO_ILEGIVEL],
  ])("%s: diz o que fazer", async (_nome, f, mensagem) => {
    await expect(lerPlanilha(f)).rejects.toThrow(mensagem);
  });

  it("o modelo preenchido traz só os clientes, sem o exemplo", async () => {
    const lidas = await linhas(arquivo(`${modeloDaPlanilha()}Ana;11987654321;;\r\n`));
    expect(lidas.map((l) => l.nome)).toEqual(["Ana"]);
  });
});
