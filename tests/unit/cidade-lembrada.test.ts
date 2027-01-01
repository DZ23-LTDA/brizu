import { describe, expect, it } from "vitest";
import {
  CHAVE_DA_CIDADE_LEMBRADA,
  esquecerCidade,
  lembrarCidade,
  lerCidadeLembrada,
  scriptDaCidadeLembrada,
} from "@/lib/marketplace/cidade-lembrada";

/** Um armazenamento de mentira, que conta o que foi gravado. */
function guarda(inicial: Record<string, string> = {}) {
  const dados = new Map(Object.entries(inicial));
  return {
    dados,
    getItem: (k: string) => dados.get(k) ?? null,
    setItem: (k: string, v: string) => void dados.set(k, v),
    removeItem: (k: string) => void dados.delete(k),
  };
}
const quebrada = {
  getItem: () => {
    throw new Error("bloqueado");
  },
  setItem: () => {
    throw new Error("bloqueado");
  },
  removeItem: () => {
    throw new Error("bloqueado");
  },
};

describe("cidade lembrada: só estado e nome, só no aparelho", () => {
  it("grava uma chave só, com a sigla em maiúsculas e o nome sem espaço nas pontas", () => {
    const g = guarda();
    lembrarCidade({ uf: "sp", cidade: "  Campinas " }, g);
    expect([...g.dados.keys()]).toEqual([CHAVE_DA_CIDADE_LEMBRADA]);
    expect(JSON.parse(g.dados.get(CHAVE_DA_CIDADE_LEMBRADA)!)).toEqual({
      uf: "SP",
      cidade: "Campinas",
    });
    expect(lerCidadeLembrada(g)).toEqual({ uf: "SP", cidade: "Campinas" });
  });

  it("o que é gravado não leva nada além de estado e nome", () => {
    const g = guarda();
    lembrarCidade({ uf: "SP", cidade: "Campinas", latitude: -22.9, quem: "ana" } as never, g);
    expect(Object.keys(JSON.parse(g.dados.get(CHAVE_DA_CIDADE_LEMBRADA)!)).sort()).toEqual([
      "cidade",
      "uf",
    ]);
  });

  it("não grava estado que não existe, nome vazio ou nome longo demais", () => {
    const g = guarda();
    lembrarCidade({ uf: "ZZ", cidade: "Xis" }, g);
    lembrarCidade({ uf: "SP", cidade: "   " }, g);
    lembrarCidade({ uf: "SP", cidade: "x".repeat(101) }, g);
    expect(g.dados.size).toBe(0);
  });

  it.each([
    "{",
    "null",
    '"SP"',
    '{"uf":"ZZ","cidade":"Xis"}',
    '{"uf":"SP"}',
    '{"uf":1,"cidade":2}',
  ])("dado estranho (%s) é lido como nada", (bruto) => {
    expect(lerCidadeLembrada(guarda({ [CHAVE_DA_CIDADE_LEMBRADA]: bruto }))).toBeNull();
  });

  it("esquece só se for a mesma cidade (sem diferença de maiúsculas)", () => {
    const g = guarda();
    lembrarCidade({ uf: "SP", cidade: "Campinas" }, g);
    esquecerCidade({ uf: "GO", cidade: "Campinas" }, g);
    esquecerCidade({ uf: "SP", cidade: "Santos" }, g);
    expect(lerCidadeLembrada(g)).toEqual({ uf: "SP", cidade: "Campinas" });
    esquecerCidade({ uf: "sp", cidade: " CAMPINAS " }, g);
    expect(g.dados.size).toBe(0);
  });

  it("sem armazenamento, ou com ele bloqueado, nada quebra: a tela só não lembra", () => {
    expect(lerCidadeLembrada(null)).toBeNull();
    expect(() => lembrarCidade({ uf: "SP", cidade: "Campinas" }, null)).not.toThrow();
    expect(lerCidadeLembrada(quebrada)).toBeNull();
    expect(() => lembrarCidade({ uf: "SP", cidade: "Campinas" }, quebrada)).not.toThrow();
    expect(() => esquecerCidade({ uf: "SP", cidade: "Campinas" }, quebrada)).not.toThrow();
  });
});

describe("cidade lembrada: o script da primeira pintura", () => {
  const script = scriptDaCidadeLembrada("onde-a-cidade");

  it("lê a mesma chave, aceita as mesmas 27 siglas e não fala com servidor nenhum", () => {
    expect(script).toContain(JSON.stringify(CHAVE_DA_CIDADE_LEMBRADA));
    expect(script).toContain(
      "AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO",
    );
    expect(script).not.toMatch(/fetch|XMLHttpRequest|sendBeacon|document\.cookie|geolocation/);
  });

  it("é uma função que se chama sozinha e engole qualquer erro", () => {
    expect(script.startsWith("(function(){try{")).toBe(true);
    expect(script.endsWith("}catch(e){}})();")).toBe(true);
    expect(script).not.toContain("</script");
  });

  it("um id com </script> não fecha o script", () => {
    const perigoso = scriptDaCidadeLembrada('x"</script><script>alert(1)//');
    expect(perigoso).not.toContain("</script");
    expect(perigoso).toContain("\\u003c/script>");
  });
});
