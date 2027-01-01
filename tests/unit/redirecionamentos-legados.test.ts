import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

/**
 * Correção 8: os endereços antigos do marketplace numa tabela só. O teste
 * prende destino e status de cada um (a unificação não pode mudar nenhum) e
 * confere que cada arquivo de rota usa a tabela em vez de uma regra própria.
 */
type Redirecionamento = {
  status: number;
  options: {
    to?: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    statusCode?: number;
    replace?: boolean;
  };
};
const ver = (r: unknown) => r as Redirecionamento;

describe("redirecionamentos legados do marketplace (tabela única)", () => {
  it("/buscar vai para /sou-cliente com 301, levando busca, UF (2 letras, maiúsculas) e cidade", () => {
    const r = ver(REDIRECIONAMENTOS_LEGADOS.buscar({ q: "corte", uf: "dfx", cidade: "brasilia" }));
    expect(r.options.to).toBe("/sou-cliente");
    expect(r.options.statusCode).toBe(301);
    expect(r.options.search).toEqual({
      q: "corte",
      uf: "DF",
      cidade: "brasilia",
      bairro: "",
      servico: "",
      disponibilidade: "",
    });
  });

  it("/barbearia/:slug vai para o perfil /:slug com 301", () => {
    const r = ver(REDIRECIONAMENTOS_LEGADOS.barbearia("studio-bela-forma"));
    expect(r.options.to).toBe("/$slug");
    expect(r.options.params).toEqual({ slug: "studio-bela-forma" });
    expect(r.options.statusCode).toBe(301);
  });

  it("/b/:slug vai para o perfil /:slug com 301", () => {
    const r = ver(REDIRECIONAMENTOS_LEGADOS.perfilCurto("studio-bela-forma"));
    expect(r.options.to).toBe("/$slug");
    expect(r.options.params).toEqual({ slug: "studio-bela-forma" });
    expect(r.options.statusCode).toBe(301);
  });

  it("/esteticas e /saloes vão para /sou-cliente com 301 (permanente, verticais movidas em definitivo)", () => {
    const esteticas = ver(REDIRECIONAMENTOS_LEGADOS.esteticas());
    const saloes = ver(REDIRECIONAMENTOS_LEGADOS.saloes());
    expect(esteticas.options.to).toBe("/sou-cliente");
    expect(esteticas.options.statusCode).toBe(301);
    expect(esteticas.options.replace).toBe(true);
    expect(saloes.options.to).toBe("/sou-cliente");
    expect(saloes.options.statusCode).toBe(301);
    expect(saloes.options.replace).toBe(true);
  });

  it.each([
    ["src/routes/buscar.index.tsx", "REDIRECIONAMENTOS_LEGADOS.buscar("],
    ["src/routes/barbearia.$slug.tsx", "REDIRECIONAMENTOS_LEGADOS.barbearia("],
    ["src/routes/b.$shopSlug.tsx", "REDIRECIONAMENTOS_LEGADOS.perfilCurto("],
    ["src/routes/esteticas.tsx", "REDIRECIONAMENTOS_LEGADOS.esteticas("],
    ["src/routes/saloes.tsx", "REDIRECIONAMENTOS_LEGADOS.saloes("],
  ])("%s usa a tabela, sem regra própria de redirect", (arquivo, chamada) => {
    const fonte = readFileSync(arquivo, "utf8");
    expect(fonte).toContain(chamada);
    expect(fonte).not.toMatch(/\bredirect\(/);
  });
});
