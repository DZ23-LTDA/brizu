import { describe, expect, it } from "vitest";
import { catalogSearchSchema, marketplaceSearchSchema } from "@/lib/marketplace/search-params";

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
    });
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
