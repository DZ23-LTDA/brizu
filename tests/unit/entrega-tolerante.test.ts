import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  entregaDescartada,
  entregarTolerante,
  registrarEEntregar,
} from "../e2e/support/entrega-tolerante";

/*
 * Interceptador do TEC-10 (medicao-privacidade): um pedido que chega enquanto
 * a página navega continua contado para a asserção de privacidade; só a
 * entrega descartada ("Fetch response has been disposed") é ignorada.
 */

const DESCARTADA = new Error("route.fulfill: Fetch response has been disposed");

describe("registrarEEntregar", () => {
  it("pedido que chegou durante a navegação continua contado", async () => {
    const coleta: { url: string }[] = [];
    const entregou = await registrarEEntregar(
      coleta,
      { url: "https://www.google-analytics.com/g/collect?en=page_view" },
      async () => {
        throw DESCARTADA;
      },
    );
    expect(entregou).toBe(false);
    expect(coleta).toEqual([{ url: "https://www.google-analytics.com/g/collect?en=page_view" }]);
  });

  it("registra antes de entregar: a entrega já vê o pedido na lista", async () => {
    const gtm: string[] = [];
    let naEntrega = -1;
    await registrarEEntregar(gtm, "gtm.js", async () => {
      naEntrega = gtm.length;
    });
    expect(naEntrega).toBe(1);
  });

  it("entrega normal devolve true", async () => {
    expect(await registrarEEntregar([], 1, async () => undefined)).toBe(true);
  });

  it("qualquer outro erro sobe, com o pedido registrado", async () => {
    const coleta: number[] = [];
    await expect(
      registrarEEntregar(coleta, 7, async () => {
        throw new Error("route.fulfill: Route is already handled!");
      }),
    ).rejects.toThrow("already handled");
    expect(coleta).toEqual([7]);
  });
});

describe("entregarTolerante e entregaDescartada", () => {
  it("só engole entrega descartada ou página fechada", async () => {
    expect(entregaDescartada(DESCARTADA)).toBe(true);
    expect(entregaDescartada(new Error("Target page, context or browser has been closed"))).toBe(
      true,
    );
    expect(entregaDescartada(new Error("net::ERR_FAILED"))).toBe(false);
    expect(entregaDescartada("Fetch response has been disposed")).toBe(true);
    await expect(
      entregarTolerante(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });

  it("o interceptador da medicao-privacidade registra antes do fulfill", () => {
    const spec = readFileSync("tests/e2e/medicao-privacidade.spec.ts", "utf8");
    expect(spec).toContain("await registrarEEntregar(r.gtm,");
    expect(spec).toMatch(/await registrarEEntregar\(\s*r\.coleta,/);
    // nenhum push solto seguido de fulfill que pudesse lançar antes do registro
    expect(spec).not.toMatch(/r\.(gtm|coleta)\.push\(/);
  });
});
