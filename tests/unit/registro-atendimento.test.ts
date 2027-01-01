import { describe, expect, it } from "vitest";

import { textoDaRecusaDaFicha } from "@/lib/clientes/ficha-saude";
import {
  cadeiaPorAtendimento,
  conferirRegistro,
  lerRespostaDaGravacaoDoRegistro,
  lerRespostaDosRegistros,
  produtosParaEnviar,
  textoDaRecusaDoRegistro,
} from "@/lib/clientes/registro-atendimento";
import { migracao } from "../support/schema-brizu";

const registro = {
  id: "r1",
  atendimento_id: "a1",
  corrige_id: null,
  motivo_correcao: null,
  sessao: 1,
  feito: "Limpeza de pele",
  produtos: [{ nome: "Ácido mandélico", lote: "L1", validade: "2027-05" }],
  area: "rosto",
  parametros: null,
  observacao: null,
  registrado_em: "2026-12-24T10:00:00Z",
  registrado_por: "Ana",
};

describe("registro do atendimento: leitura da resposta do banco", () => {
  it("lê registros e retornos", () => {
    const r = lerRespostaDosRegistros({
      ok: true,
      registros: [registro],
      tem_mais: true,
      proximo: "r1",
      retornos: [
        {
          id: "x",
          atendimento_id: "a1",
          para: "2027-01-10",
          motivo: null,
          situacao: "recommended",
        },
      ],
    });
    expect(r).toMatchObject({
      tipo: "registros",
      temMais: true,
      proximo: "r1",
    });
    if (r.tipo === "registros") {
      expect(r.registros[0]?.produtos?.[0]?.lote).toBe("L1");
      expect(r.retornos[0]?.situacao).toBe("recommended");
    }
  });

  it("recusa vira recusada; forma inesperada vira erro", () => {
    expect(lerRespostaDosRegistros({ ok: false, code: "SEM_PERMISSAO" })).toEqual({
      tipo: "recusada",
      codigo: "SEM_PERMISSAO",
    });
    expect(() => lerRespostaDosRegistros(null)).toThrow();
    expect(() =>
      lerRespostaDosRegistros({
        ok: true,
        registros: [{ id: 1 }],
        tem_mais: false,
        proximo: null,
        retornos: [],
      }),
    ).toThrow();
    expect(() =>
      lerRespostaDosRegistros({
        ok: true,
        registros: [],
        tem_mais: false,
        proximo: null,
        retornos: [{ id: "x", atendimento_id: null, para: "d", motivo: null, situacao: "outra" }],
      }),
    ).toThrow();
  });

  it('resposta sem o sinal de "tem mais" é erro: o corte nunca pode ser calado', () => {
    expect(() => lerRespostaDosRegistros({ ok: true, registros: [], retornos: [] })).toThrow();
  });

  it("gravação", () => {
    expect(lerRespostaDaGravacaoDoRegistro({ ok: true, id: "r", sessao: 2 })).toEqual({
      ok: true,
      id: "r",
      sessao: 2,
    });
    expect(lerRespostaDaGravacaoDoRegistro({ ok: false, code: "JA_REGISTRADO" })).toEqual({
      ok: false,
      codigo: "JA_REGISTRADO",
    });
    expect(textoDaRecusaDoRegistro("RETORNO_JA_ENVIADO")).toMatch(/Salve sem a data de retorno/);
    expect(() => lerRespostaDaGravacaoDoRegistro({ ok: true })).toThrow();
  });

  it("agrupa por atendimento, mantendo a ordem (a mais nova primeiro)", () => {
    const corr = { ...registro, id: "r2", corrige_id: "r1", motivo_correcao: "lote errado" };
    const mapa = cadeiaPorAtendimento([
      corr,
      registro,
      { ...registro, id: "r3", atendimento_id: "a2" },
    ]);
    expect(mapa.get("a1")?.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(mapa.get("a2")?.map((r) => r.id)).toEqual(["r3"]);
  });
});

describe("registro do atendimento: o que se confere antes de enviar", () => {
  const ok = { feito: "Limpeza de pele", produtos: [{ nome: "Gel", lote: "L1" }] };
  it("aceita o registro bom e recusa os limites do banco", () => {
    expect(conferirRegistro(ok)).toBeNull();
    expect(conferirRegistro({ ...ok, feito: "ok" })).toBe("REGISTRO_FEITO_INVALIDO");
    expect(conferirRegistro({ ...ok, feito: "x".repeat(501) })).toBe("REGISTRO_FEITO_INVALIDO");
    expect(conferirRegistro({ ...ok, area: "a".repeat(121) })).toBe("REGISTRO_INVALIDO");
    expect(conferirRegistro({ ...ok, produtos: Array(21).fill({ nome: "x" }) })).toBe(
      "PRODUTOS_INVALIDOS",
    );
    expect(conferirRegistro({ ...ok, produtos: [{ nome: " " }] })).toBe("PRODUTOS_INVALIDOS");
    expect(conferirRegistro({ ...ok, retornoMotivo: "m".repeat(201) })).toBe("RETORNO_INVALIDO");
  });

  it("os produtos vão sem campo vazio e com o nome aparado", () => {
    expect(
      produtosParaEnviar([{ nome: " Gel ", lote: " ", validade: "2027-01" }, { nome: "  " }]),
    ).toEqual([{ nome: "Gel", validade: "2027-01" }]);
  });
});

describe("registro do atendimento: texto das recusas", () => {
  it("todo código que as RPCs do registro podem devolver tem texto próprio", () => {
    const sql = migracao("20261124003176_brizu_ficha_do_cliente.sql");
    const inicio = sql.indexOf("-- 5b. registro do atendimento");
    const fim = sql.indexOf("-- 6. LGPD");
    expect(inicio).toBeGreaterThan(-1);
    const trecho = sql.slice(inicio, fim);
    const codigos = new Set<string>();
    for (const m of trecho.matchAll(/'code', '([A-Z_]+)'/g)) codigos.add(m[1]!);
    for (const m of trecho.matchAll(/RETURN '([A-Z_]+)'/g)) codigos.add(m[1]!);
    expect(codigos.size).toBeGreaterThan(12);
    const generico = textoDaRecusaDoRegistro("CODIGO_QUE_NAO_EXISTE");
    for (const c of codigos) expect(textoDaRecusaDoRegistro(c), c).not.toBe(generico);
  });

  it("código desconhecido ou herdado do objeto não vaza", () => {
    for (const c of ["constructor", "__proto__", "XPTO"]) {
      expect(textoDaRecusaDoRegistro(c)).toBe("Não foi possível concluir agora. Tente de novo.");
    }
    expect(textoDaRecusaDaFicha("SEM_PERMISSAO")).not.toBe(
      textoDaRecusaDoRegistro("SEM_PERMISSAO"),
    );
  });
});
