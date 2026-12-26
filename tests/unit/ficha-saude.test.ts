import { describe, expect, it } from "vitest";

import {
  lerRespostaDaFicha,
  lerRespostaDaGravacao,
  lerRespostaDosSinais,
  textoDaRecusaDaFicha,
} from "@/lib/clientes/ficha-saude";
import { migracao } from "../support/schema-brizu";

const ficha = {
  id: "f1",
  respostas: { versao_formulario: 1, blocos: { saude: { diabetes: true } } },
  alertas: ["diabetes"],
  legado: false,
  origem: "equipe",
  versao_formulario: 1,
  preenchida_em: "2026-12-24T10:00:00Z",
};

describe("ficha de saúde: leitura da resposta do banco", () => {
  it("lê o conteúdo completo", () => {
    const r = lerRespostaDaFicha({
      ok: true,
      conteudo: true,
      pode_gravar: true,
      ficha,
      versoes: [
        {
          id: "f1",
          preenchida_em: "2026-12-24T10:00:00Z",
          origem: "equipe",
          preenchida_por: "Ana",
        },
      ],
      versoes_tem_mais: false,
      versoes_proximo: null,
    });
    expect(r).toMatchObject({ tipo: "conteudo", podeGravar: true });
    if (r.tipo === "conteudo") {
      expect(r.ficha?.alertas).toEqual(["diabetes"]);
      expect(r.versoes[0]?.preenchidaPor).toBe("Ana");
    }
  });

  it("cliente sem ficha vem como conteúdo sem ficha", () => {
    const r = lerRespostaDaFicha({
      ok: true,
      conteudo: true,
      pode_gravar: true,
      ficha: null,
      versoes: [],
      versoes_tem_mais: false,
      versoes_proximo: null,
    });
    expect(r).toMatchObject({ tipo: "conteudo", ficha: null, versoes: [], versoesTemMais: false });
  });

  it("a recepção recebe só o sinal, e uma resposta com conteúdo misturado ao sinal é recusada", () => {
    expect(
      lerRespostaDaFicha({ ok: true, conteudo: false, pode_gravar: false, tem_alerta: true }),
    ).toEqual({
      tipo: "so_sinal",
      temAlerta: true,
    });
    expect(() =>
      lerRespostaDaFicha({ ok: true, conteudo: false, pode_gravar: true, tem_alerta: true }),
    ).toThrow();
  });

  it('resposta sem o sinal de "tem mais" das versões é erro: o corte nunca pode ser calado', () => {
    expect(() =>
      lerRespostaDaFicha({ ok: true, conteudo: true, pode_gravar: true, ficha: null, versoes: [] }),
    ).toThrow();
  });

  it("ficha de antes do formulário vem como legada, com o conteúdo cru e sem inventar blocos", () => {
    const r = lerRespostaDaFicha({
      ok: true,
      conteudo: true,
      pode_gravar: true,
      ficha: { ...ficha, respostas: { antigo: "diabetes" }, alertas: [], legado: true },
      versoes: [],
      versoes_tem_mais: false,
      versoes_proximo: null,
    });
    expect(r).toMatchObject({ tipo: "conteudo" });
    if (r.tipo === "conteudo") {
      expect(r.ficha).toMatchObject({
        legado: true,
        respostas: null,
        respostasLegadas: { antigo: "diabetes" },
      });
    }
    // formato antigo que nem objeto é (lista, texto): vem cru, sem derrubar a leitura
    const lista = lerRespostaDaFicha({
      ok: true,
      conteudo: true,
      pode_gravar: true,
      ficha: { ...ficha, respostas: ["a", "b"], alertas: [], legado: true },
      versoes: [],
      versoes_tem_mais: false,
      versoes_proximo: null,
    });
    expect(lista).toMatchObject({
      tipo: "conteudo",
      ficha: { legado: true, respostasLegadas: ["a", "b"] },
    });
    // sem a marca de legado, resposta fora do formulário é erro (nunca uma ficha vazia que parece verdadeira)
    expect(() =>
      lerRespostaDaFicha({
        ok: true,
        conteudo: true,
        pode_gravar: true,
        ficha: { ...ficha, respostas: { antigo: "x" } },
        versoes: [],
        versoes_tem_mais: false,
        versoes_proximo: null,
      }),
    ).toThrow();
  });

  it("recusa vira recusada; forma inesperada vira erro (nunca uma ficha vazia que parece verdadeira)", () => {
    expect(lerRespostaDaFicha({ ok: false, code: "NAO_ENCONTRADO" })).toEqual({
      tipo: "recusada",
      codigo: "NAO_ENCONTRADO",
    });
    expect(() => lerRespostaDaFicha(null)).toThrow();
    expect(() => lerRespostaDaFicha({ ok: true })).toThrow();
    expect(() =>
      lerRespostaDaFicha({
        ok: true,
        conteudo: true,
        pode_gravar: true,
        ficha: { ...ficha, alertas: ["inventado"] },
        versoes: [],
        versoes_tem_mais: false,
        versoes_proximo: null,
      }),
    ).toThrow();
  });

  it("gravação e sinais", () => {
    expect(lerRespostaDaGravacao({ ok: true, id: "x", alertas: ["alergia"] })).toEqual({
      ok: true,
      id: "x",
      alertas: ["alergia"],
    });
    expect(lerRespostaDaGravacao({ ok: false, code: "SEM_PERMISSAO" })).toEqual({
      ok: false,
      codigo: "SEM_PERMISSAO",
    });
    expect(() => lerRespostaDaGravacao({ ok: true })).toThrow();
    expect([...lerRespostaDosSinais({ ok: true, com_alerta: ["a", "b"] })]).toEqual(["a", "b"]);
    expect(() => lerRespostaDosSinais({ ok: false, code: "SEM_SESSAO" })).toThrow();
  });
});

describe("ficha de saúde: texto das recusas", () => {
  it("todo código que as RPCs podem devolver tem texto próprio, em português", () => {
    const completo = migracao("20261124003176_brizu_ficha_do_cliente.sql");
    // só a parte da ficha (o registro do atendimento tem os códigos e os textos dele em registro-atendimento.test.ts)
    const sql = completo.slice(0, completo.indexOf("-- 5b. registro do atendimento"));
    expect(sql.length).toBeGreaterThan(1000);
    const codigos = new Set<string>();
    for (const m of sql.matchAll(/'code', '([A-Z_]+)'/g)) codigos.add(m[1]!);
    // códigos do validador (devolvidos como 'code', v_erro)
    for (const m of sql.matchAll(/RETURN '([A-Z_]+)'/g)) codigos.add(m[1]!);
    expect(codigos.size).toBeGreaterThan(8);
    const generico = textoDaRecusaDaFicha("CODIGO_QUE_NAO_EXISTE");
    for (const codigo of codigos) {
      const texto = textoDaRecusaDaFicha(codigo);
      expect(texto, codigo).not.toBe(generico);
      expect(texto).not.toMatch(/[A-Z]{2,}_[A-Z]/);
    }
  });

  it("os códigos do validador do código (minúsculas, com sufixo) têm o mesmo texto dos do banco", () => {
    expect(textoDaRecusaDaFicha("bloco_invalido:saude")).toBe(
      textoDaRecusaDaFicha("BLOCO_INVALIDO"),
    );
    expect(textoDaRecusaDaFicha("saude_obrigatoria")).toBe(
      textoDaRecusaDaFicha("SAUDE_OBRIGATORIA"),
    );
    expect(textoDaRecusaDaFicha("bloco_nao_existe:cabelo")).toBe(
      textoDaRecusaDaFicha("BLOCO_NAO_EXISTE"),
    );
  });

  it("código desconhecido não vaza o código cru, nem propriedade herdada do objeto", () => {
    expect(textoDaRecusaDaFicha("XPTO_ESTRANHO")).not.toContain("XPTO");
    for (const c of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(textoDaRecusaDaFicha(c)).toBe("Não foi possível concluir agora. Tente de novo.");
    }
  });
});
