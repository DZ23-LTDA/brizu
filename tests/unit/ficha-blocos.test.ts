import { describe, expect, it } from "vitest";

import {
  ALERTA_IDS,
  BLOCOS,
  BLOCOS_POR_RAMO,
  BLOCO_IDS,
  NOME_DO_ALERTA,
  VERSAO_FORMULARIO,
  alertasDaFicha,
  blocosDaEmpresa,
  validarRespostas,
} from "@/lib/loja/ficha-blocos";
import { RAMO_IDS } from "@/lib/loja/ramos";
import { migracao } from "../support/schema-brizu";

const ficha = (blocos: Record<string, unknown>) => ({
  versao_formulario: VERSAO_FORMULARIO,
  blocos,
});

describe("ficha do cliente: mapa ramo → bloco", () => {
  it("todo ramo tem a saúde e nenhum ramo ficou sem mapa", () => {
    expect(Object.keys(BLOCOS_POR_RAMO).sort()).toEqual([...RAMO_IDS].sort());
    for (const ramo of RAMO_IDS) expect(BLOCOS_POR_RAMO[ramo][0]).toBe("saude");
  });

  it("só aponta para blocos que existem, sem repetir, e todo bloco é usado por algum ramo", () => {
    const usados = new Set<string>();
    for (const ramo of RAMO_IDS) {
      const lista = BLOCOS_POR_RAMO[ramo];
      expect(new Set(lista).size).toBe(lista.length);
      for (const bloco of lista) {
        expect(BLOCO_IDS).toContain(bloco);
        usados.add(bloco);
      }
    }
    expect([...usados].sort()).toEqual([...BLOCO_IDS].sort());
  });

  it("o bloco de saúde é o único que o cliente preenche pelo celular", () => {
    expect(BLOCO_IDS.filter((id) => BLOCOS[id].clientePreenche)).toEqual(["saude"]);
  });

  it("todo alerta declarado em campo existe no vocabulário e tem nome", () => {
    for (const id of BLOCO_IDS) {
      for (const campo of BLOCOS[id].campos) {
        if ("alerta" in campo && campo.alerta) expect(ALERTA_IDS).toContain(campo.alerta);
      }
    }
    for (const alerta of ALERTA_IDS) expect(NOME_DO_ALERTA[alerta].length).toBeGreaterThan(0);
  });

  it("ids de campo não repetem dentro do bloco", () => {
    for (const id of BLOCO_IDS) {
      const campos = BLOCOS[id].campos.map((c) => c.id);
      expect(new Set(campos).size).toBe(campos.length);
    }
  });

  it("empresa com mais de um ramo une os blocos na ordem fixa; ramo inválido é ignorado", () => {
    expect(blocosDaEmpresa(["nails", "salao", "xyz", 3]).map((b) => b.id)).toEqual([
      "saude",
      "cabelo",
      "unhas",
    ]);
    expect(blocosDaEmpresa(null).map((b) => b.id)).toEqual(["saude"]);
  });
});

describe("ficha do cliente: validação e alertas", () => {
  it("aceita ficha válida e devolve os alertas estruturados", () => {
    const r = validarRespostas(
      ["podologia"],
      ficha({
        saude: { alergias: ["látex"], diabetes: true, gestante: false },
        pes: { micose: true, calcado: "tênis" },
      }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.alertas).toEqual(["alergia", "diabetes", "micose"]);
  });

  it("texto livre nunca gera alerta", () => {
    const r = validarRespostas(
      ["estetica"],
      ficha({ saude: { observacao: "tenho alergia a tudo, diabetes" } }),
    );
    expect(r.ok && r.alertas).toEqual([]);
  });

  it("lista vazia e 'não' não geram alerta", () => {
    expect(
      alertasDaFicha({
        versao_formulario: 1,
        blocos: { saude: { alergias: [], diabetes: false } },
      }),
    ).toEqual([]);
  });

  it("recusa bloco que a empresa não tem, campo desconhecido, tipo errado e texto grande", () => {
    expect(validarRespostas(["nails"], ficha({ saude: {}, cabelo: {} }))).toEqual({
      ok: false,
      erro: "bloco_nao_existe:cabelo",
    });
    expect(validarRespostas(["nails"], ficha({ saude: { inventado: true } }))).toEqual({
      ok: false,
      erro: "bloco_invalido:saude",
    });
    expect(validarRespostas(["nails"], ficha({ saude: { diabetes: "sim" } })).ok).toBe(false);
    expect(validarRespostas(["nails"], ficha({ saude: { observacao: "x".repeat(501) } })).ok).toBe(
      false,
    );
    expect(validarRespostas(["pele"], ficha({ saude: { alergias: Array(21).fill("a") } })).ok).toBe(
      false,
    );
  });

  it("a saúde é obrigatória e a versão do formulário tem de ser conhecida", () => {
    expect(validarRespostas(["nails"], ficha({ unhas: {} }))).toEqual({
      ok: false,
      erro: "saude_obrigatoria",
    });
    expect(validarRespostas(["nails"], { versao_formulario: 99, blocos: {} })).toEqual({
      ok: false,
      erro: "versao_desconhecida",
    });
    expect(validarRespostas(["nails"], null).ok).toBe(false);
    expect(validarRespostas(["nails"], { versao_formulario: 1, blocos: [] }).ok).toBe(false);
  });

  it("escolha fora das opções é recusada", () => {
    expect(validarRespostas(["estetica"], ficha({ saude: {}, pele: { fototipo: "VII" } })).ok).toBe(
      false,
    );
    expect(validarRespostas(["estetica"], ficha({ saude: {}, pele: { fototipo: "III" } })).ok).toBe(
      true,
    );
  });
});

describe("ficha do cliente: o banco repete o formulário do código", () => {
  const sql = migracao("20261124003176_brizu_ficha_do_cliente.sql");
  const corpo = (nome: string): string => {
    const inicio = sql.indexOf(`CREATE OR REPLACE FUNCTION private.${nome}()`);
    expect(inicio).toBeGreaterThan(-1);
    const valores = sql.indexOf("VALUES", inicio);
    return sql.slice(valores, sql.indexOf("$$;", valores));
  };

  it("private.brizu_ficha_campos tem exatamente os campos, tipos, limites, alertas e opções de BLOCOS", () => {
    const esperado: string[] = [];
    for (const id of BLOCO_IDS) {
      for (const campo of BLOCOS[id].campos) {
        const maximo = campo.tipo === "texto" ? String(campo.max) : "NULL";
        const alerta = "alerta" in campo && campo.alerta ? `'${campo.alerta}'` : "NULL";
        const opcoes =
          campo.tipo === "escolha"
            ? `ARRAY[${campo.opcoes.map((o) => `'${o}'`).join(", ")}]`
            : "NULL";
        esperado.push(`${id}|${campo.id}|${campo.tipo}|${maximo}|${alerta}|${opcoes}`);
      }
    }
    const linhas = [
      ...corpo("brizu_ficha_campos").matchAll(
        /\('(\w+)', '(\w+)', '(\w+)', (NULL(?:::integer)?|\d+), (NULL|'\w+'), (NULL(?:::text\[\])?|ARRAY\[[^\]]*\])\)/g,
      ),
    ].map(
      (m) =>
        `${m[1]}|${m[2]}|${m[3]}|${m[4]!.replace("::integer", "")}|${m[5]}|${m[6]!.replace("::text[]", "")}`,
    );
    expect(linhas).toEqual(esperado);
  });

  it("private.brizu_ficha_blocos_por_ramo tem exatamente o mapa ramo → bloco", () => {
    const esperado = RAMO_IDS.flatMap((ramo) =>
      BLOCOS_POR_RAMO[ramo].map((bloco) => `${ramo}|${bloco}`),
    );
    const linhas = [...corpo("brizu_ficha_blocos_por_ramo").matchAll(/\('(\w+)', '(\w+)'\)/g)].map(
      (m) => `${m[1]}|${m[2]}`,
    );
    expect([...linhas].sort()).toEqual([...esperado].sort());
  });

  it("os alertas do banco são os dos campos do código, e o vocabulário do código é todo usado", () => {
    const noBanco = new Set(
      [
        ...corpo("brizu_ficha_campos").matchAll(
          /'(\w+)', (?:NULL|\d+)(?:::integer)?, '(\w+)', (?:NULL|ARRAY)/g,
        ),
      ].map((m) => m[2]),
    );
    const noCodigo = new Set(
      BLOCO_IDS.flatMap((id) =>
        BLOCOS[id].campos.flatMap((c) => ("alerta" in c && c.alerta ? [c.alerta] : [])),
      ),
    );
    expect([...noBanco].sort()).toEqual([...noCodigo].sort());
    expect([...noCodigo].sort()).toEqual([...ALERTA_IDS].sort());
  });
});
