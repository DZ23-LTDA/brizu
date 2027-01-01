import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  buscarComNovaTentativa,
  entregaDescartada,
  entregarTolerante,
  quedaDoSocket,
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

describe("buscarComNovaTentativa (queda do socket no route.fetch)", () => {
  const QUEDA = new Error("apiRequestContext.fetch: read ECONNRESET");

  /** Busca que falha com `erros` em ordem e depois devolve "ok"; conta as chamadas. */
  function buscaQueFalha(erros: unknown[]) {
    let chamadas = 0;
    const buscar = async () => {
      chamadas++;
      if (chamadas <= erros.length) throw erros[chamadas - 1];
      return "ok";
    };
    return { buscar, chamadas: () => chamadas };
  }

  it("repete a queda do socket e entrega a resposta da tentativa seguinte", async () => {
    const b = buscaQueFalha([QUEDA, new Error("socket hang up")]);
    await expect(
      buscarComNovaTentativa(b.buscar, { podeRepetir: true, esperaMs: 0 }),
    ).resolves.toBe("ok");
    expect(b.chamadas()).toBe(3);
  });

  it("avisa cada queda repetida, com a tentativa", async () => {
    const b = buscaQueFalha([QUEDA, QUEDA]);
    const avisos: number[] = [];
    await buscarComNovaTentativa(b.buscar, {
      podeRepetir: true,
      esperaMs: 0,
      aoRepetir: (_erro, tentativa) => avisos.push(tentativa),
    });
    expect(avisos).toEqual([1, 2]);
  });

  it("para no limite de tentativas e sobe o último erro", async () => {
    const b = buscaQueFalha([QUEDA, QUEDA, QUEDA, QUEDA]);
    await expect(
      buscarComNovaTentativa(b.buscar, { podeRepetir: true, tentativas: 3, esperaMs: 0 }),
    ).rejects.toThrow("ECONNRESET");
    expect(b.chamadas()).toBe(3);
  });

  it("não repete outro erro nem método que não pode ser repetido", async () => {
    const outro = buscaQueFalha([new Error("net::ERR_FAILED")]);
    await expect(
      buscarComNovaTentativa(outro.buscar, { podeRepetir: true, esperaMs: 0 }),
    ).rejects.toThrow("ERR_FAILED");
    expect(outro.chamadas()).toBe(1);

    const post = buscaQueFalha([QUEDA]);
    await expect(
      buscarComNovaTentativa(post.buscar, { podeRepetir: false, esperaMs: 0 }),
    ).rejects.toThrow("ECONNRESET");
    expect(post.chamadas()).toBe(1);
  });

  it("reconhece só as quedas do socket", () => {
    expect(quedaDoSocket(QUEDA)).toBe(true);
    expect(quedaDoSocket("socket hang up")).toBe(true);
    expect(quedaDoSocket(new Error("write EPIPE"))).toBe(true);
    expect(quedaDoSocket(new Error("Fetch response has been disposed"))).toBe(false);
    expect(quedaDoSocket(new Error("net::ERR_FAILED"))).toBe(false);
  });

  it("o interceptador busca o app com nova tentativa e não conta a página que já navegou", () => {
    const spec = readFileSync("tests/e2e/medicao-privacidade.spec.ts", "utf8");
    expect(spec).toMatch(/resposta = await buscarComNovaTentativa\(\s*\(\) =>\s*rota\.fetch\(/);
    expect(spec).toContain('podeRepetir: ["GET", "HEAD"].includes(pedido.method())');
    // a queda recuperada fica registrada e no relatório do teste
    expect(spec).toContain("r.repetidos.push(queda)");
    expect(spec).toContain('type: "queda do socket repetida"');
    expect(spec).toMatch(/if \(entregaDescartada\(e\)\) return;\s*r\.falhas\.push/);
    // nenhum route.fetch solto, sem a nova tentativa
    expect(spec.match(/rota\.fetch\(/g)).toHaveLength(1);
  });
});
