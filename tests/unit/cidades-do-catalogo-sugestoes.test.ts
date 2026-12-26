import { readFileSync } from "node:fs";
import { describe, expect, it, vi, type Mock } from "vitest";
import { agruparCidades } from "@/lib/marketplace/cidades-do-catalogo";
import { responderSugestoes } from "@/lib/marketplace/cidades-do-catalogo.functions";

const CIDADES = agruparCidades([
  { uf: "SP", cidade: "Campinas", perfis: 1 },
  { uf: "GO", cidade: "Campinas", perfis: 1 },
  { uf: "SP", cidade: "São Paulo", perfis: 1 },
]);
const LIBERADO = { allowed: true, count: 1, retryAfter: 0 };
const RECUSADO = { allowed: false, count: 999, retryAfter: 30 };

type Falsos = { ip: string; contar: Mock; cidades: Mock };

function montar(sobre: Partial<Falsos> = {}): Falsos {
  return {
    ip: "203.0.113.7",
    contar: vi.fn().mockResolvedValue(LIBERADO),
    cidades: vi.fn().mockResolvedValue(CIDADES),
    ...sobre,
  };
}

describe("sugestões de cidade: resposta e limite de ritmo", () => {
  it("devolve as cidades que começam com o texto, só sigla e nome", async () => {
    const deps = montar();
    expect(await responderSugestoes({ texto: "camp" }, deps)).toEqual({
      estado: "ok",
      cidades: [
        { uf: "GO", cidade: "Campinas" },
        { uf: "SP", cidade: "Campinas" },
      ],
    });
    expect(await responderSugestoes({ texto: "camp", uf: "sp" }, deps)).toEqual({
      estado: "ok",
      cidades: [{ uf: "SP", cidade: "Campinas" }],
    });
  });

  it("gasta o balde do IP (120 em 5 min) antes do balde do site (6.000)", async () => {
    const deps = montar();
    await responderSugestoes({ texto: "camp" }, deps);
    expect(deps.contar.mock.calls).toEqual([
      ["cidades-do-catalogo:203.0.113.7", 120, 300],
      ["cidades-do-catalogo:global", 6000, 300],
    ]);
  });

  it("IP desconhecido divide um balde mais largo (600 em 5 min)", async () => {
    const deps = montar({ ip: "unknown" });
    await responderSugestoes({ texto: "camp" }, deps);
    expect(deps.contar.mock.calls[0]).toEqual(["cidades-do-catalogo:ip-desconhecido", 600, 300]);
  });

  it("quem estourou o próprio limite não gasta o do site nem consulta as cidades", async () => {
    const deps = montar({ contar: vi.fn().mockResolvedValue(RECUSADO) });
    expect(await responderSugestoes({ texto: "camp" }, deps)).toEqual({
      estado: "limite",
      cidades: [],
    });
    expect(deps.contar).toHaveBeenCalledTimes(1);
    expect(deps.cidades).not.toHaveBeenCalled();
  });

  it("limite do site estourado, ou contador que lança: sem sugestões, sem erro", async () => {
    const doSite = montar({
      contar: vi.fn().mockResolvedValueOnce(LIBERADO).mockResolvedValueOnce(RECUSADO),
    });
    expect((await responderSugestoes({ texto: "camp" }, doSite)).estado).toBe("limite");
    const quebrado = montar({ contar: vi.fn().mockRejectedValue(new Error("fora do ar")) });
    expect((await responderSugestoes({ texto: "camp" }, quebrado)).estado).toBe("limite");
    expect(quebrado.cidades).not.toHaveBeenCalled();
  });

  it("sem lista de cidades (leitura lenta ou falhando): responde indisponível, sem erro", async () => {
    const deps = montar({ cidades: vi.fn().mockRejectedValue(new Error("catalog_cities_slow")) });
    expect(await responderSugestoes({ texto: "camp" }, deps)).toEqual({
      estado: "indisponivel",
      cidades: [],
    });
  });
});

describe("sugestões de cidade: o texto digitado não vai para log nem para a URL", () => {
  const MARCA = "zzcidadesecreta";

  it("nenhum registrador recebe o texto, nem na falha nem no limite", async () => {
    const saidas: unknown[][] = [];
    const espioes = (["log", "info", "warn", "error", "debug"] as const).map((nivel) =>
      vi.spyOn(console, nivel).mockImplementation((...args) => void saidas.push(args)),
    );
    try {
      const falha = montar({ cidades: vi.fn().mockRejectedValue(new Error("x")) });
      await responderSugestoes({ texto: MARCA, uf: "SP" }, falha);
      const limite = montar({ contar: vi.fn().mockResolvedValue(RECUSADO) });
      await responderSugestoes({ texto: MARCA }, limite);
      const ok = montar();
      await responderSugestoes({ texto: MARCA }, ok);
      const recebido = JSON.stringify([
        saidas,
        falha.contar.mock.calls,
        limite.contar.mock.calls,
        ok.contar.mock.calls,
      ]);
      expect(recebido).not.toContain(MARCA);
    } finally {
      for (const e of espioes) e.mockRestore();
    }
  });

  it("o pedido é POST (texto no corpo) e a função não registra nada", () => {
    const fonte = readFileSync("src/lib/marketplace/cidades-do-catalogo.functions.ts", "utf8");
    expect(fonte).toContain('createServerFn({ method: "POST" })');
    expect(fonte).not.toMatch(/logger|console\./);
  });

  it("o registro da leitura das cidades (no cache) recebe só a causa, nunca o pedido", () => {
    const fonte = readFileSync("src/lib/marketplace/cidades-do-catalogo.server.ts", "utf8");
    const registros = fonte.match(/logger\.\w+\(/g) ?? [];
    expect(registros).toEqual(["logger.error(", "logger.error(", "logger.error("]);
    expect(fonte).toContain(
      'logger.error("[cidades-do-catalogo] a leitura das cidades falhou", erro)',
    );
    expect(fonte).toContain(
      'logger.error("[cidades-do-catalogo] a leitura das lojas por cidade falhou", erro)',
    );
    expect(fonte).toContain("teto: MAXIMO_DE_PERFIS,");
  });
});
