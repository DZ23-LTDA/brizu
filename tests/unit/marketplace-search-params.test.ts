import { describe, expect, it } from "vitest";
import { catalogSearchSchema, marketplaceSearchSchema } from "@/lib/marketplace/search-params";
import { hojeDaPlataforma, ultimoDiaDaBusca } from "@/lib/loja/tem-horario-pagina";
import { somarDias } from "@/lib/shop-clock";

describe("public marketplace search contracts", () => {
  it("preserves missing search defaults", () => {
    expect(marketplaceSearchSchema.parse({})).toEqual({ q: "", uf: "", cidade: "" });
    expect(catalogSearchSchema.parse({})).toEqual({
      q: "",
      uf: "",
      cidade: "",
      bairro: "",
      servico: "",
      disponibilidade: "",
      pagina: 1,
      data: "",
    });
  });

  it("preserves valid filters and coerces one-based page numbers", () => {
    const search = {
      q: "Corte",
      uf: "SP",
      cidade: "Santos",
      bairro: "Centro",
      servico: "Barba",
      disponibilidade: "sim",
      pagina: "3",
      data: "2000-01-01",
      unknown: "ignored",
    };
    expect(catalogSearchSchema.parse(search)).toEqual({
      q: "Corte",
      uf: "SP",
      cidade: "Santos",
      bairro: "Centro",
      servico: "Barba",
      disponibilidade: "sim",
      pagina: 3,
      // dia vencido (fora de hoje..último dia da etapa de data) não vira filtro
      data: "",
    });
  });

  it("keeps a valid search day and drops invalid ones (R57 F3)", () => {
    const hoje = hojeDaPlataforma();
    expect(catalogSearchSchema.parse({ data: hoje }).data).toBe(hoje);
    expect(catalogSearchSchema.parse({ data: "2999-01-01" }).data).toBe("");
    // a janela é a da etapa de data do /agendar (14 dias): o 15º dia já não vale
    expect(catalogSearchSchema.parse({ data: ultimoDiaDaBusca(hoje) }).data).toBe(
      ultimoDiaDaBusca(hoje),
    );
    expect(catalogSearchSchema.parse({ data: somarDias(ultimoDiaDaBusca(hoje), 1) }).data).toBe("");
    expect(catalogSearchSchema.parse({ data: "amanhã" }).data).toBe("");
    expect(catalogSearchSchema.parse({ data: 20300101 }).data).toBe("");
  });

  it.each([null, 12, true, [], {}])("falls back for non-string filters: %j", (value) => {
    expect(marketplaceSearchSchema.parse({ q: value, uf: value, cidade: value })).toEqual({
      q: "",
      uf: "",
      cidade: "",
    });
  });

  it.each([undefined, null, "", "invalid", "0", "-1", "1.5", Infinity])(
    "falls back for invalid page values: %j",
    (pagina) => {
      expect(catalogSearchSchema.parse({ pagina }).pagina).toBe(1);
    },
  );

  it("preserves availability fallback", () => {
    expect(catalogSearchSchema.parse({ disponibilidade: "nao" }).disponibilidade).toBe("");
  });

  it("supports the router Standard Schema validation interface", async () => {
    const result = await catalogSearchSchema["~standard"].validate({ pagina: "2" });
    expect(result.issues).toBeUndefined();
    if (result.issues) throw new Error("Search validation failed");
    expect(result.value.pagina).toBe(2);
    expect(result.value.q).toBe("");
  });
});
