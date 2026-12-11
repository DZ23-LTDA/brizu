import { describe, expect, it } from "vitest";
import { Route as Privacidade } from "@/routes/privacidade";
import { Route as BuscarIndex } from "@/routes/buscar.index";

/**
 * Endereços antigos têm de sair com UM pulo permanente (301): a busca transfere
 * a relevância para o destino. Um 307 (padrão do router) diria "temporário", e
 * um pulo intermediário (normalização da busca) cria cadeia de redirecionamento.
 */
type Lancado = { options?: { to?: string; statusCode?: number; search?: Record<string, unknown> } };

function lancadoPor(beforeLoad: unknown, arg: unknown): Lancado {
  expect(beforeLoad).toBeTypeOf("function");
  try {
    (beforeLoad as (a: unknown) => unknown)(arg);
  } catch (e) {
    return e as Lancado;
  }
  throw new Error("beforeLoad não redirecionou");
}

describe("redirecionamentos legados em um pulo só, permanentes", () => {
  it("/privacidade vai para /politica com 301", () => {
    const r = lancadoPor(Privacidade.options.beforeLoad, {});
    expect(r.options?.to).toBe("/politica");
    expect(r.options?.statusCode).toBe(301);
  });

  it("/buscar não normaliza a busca antes (sem validateSearch, sem 307 intermediário)", () => {
    expect((BuscarIndex.options as { validateSearch?: unknown }).validateSearch).toBeUndefined();
  });

  it("/buscar lê a busca crua e vai direto para /sou-cliente com 301", () => {
    const r = lancadoPor(BuscarIndex.options.beforeLoad, {
      location: { search: { q: "corte", uf: "df" } },
    });
    expect(r.options?.to).toBe("/sou-cliente");
    expect(r.options?.statusCode).toBe(301);
    expect(r.options?.search).toMatchObject({ q: "corte", uf: "DF", cidade: "" });
  });

  it("/buscar com busca malformada não quebra: redireciona com os campos limpos", () => {
    const r = lancadoPor(BuscarIndex.options.beforeLoad, {
      location: { search: { q: 123, uf: ["x"], cidade: { a: 1 } } },
    });
    expect(r.options?.to).toBe("/sou-cliente");
    expect(r.options?.statusCode).toBe(301);
    expect(r.options?.search).toMatchObject({ q: "", uf: "", cidade: "" });
  });

  it("/buscar sem busca nenhuma também vai direto (campos vazios)", () => {
    const r = lancadoPor(BuscarIndex.options.beforeLoad, { location: { search: {} } });
    expect(r.options?.statusCode).toBe(301);
    expect(r.options?.search).toMatchObject({ q: "", uf: "", cidade: "" });
  });
});
