/**
 * R50, lote 2: muitas conversas indo para a equipe juntas (a fila da Sofia que
 * manda várias respostas para revisão depois de uma queda) não viram uma
 * rajada de avisos na central de atendimento humano: acima do limite, um aviso
 * só, com a contagem, também no escalonamento de 1, 3 e 5 min.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  agruparAvisos,
  AVISOS_INDIVIDUAIS_MAX,
  ESCALONAMENTO_ENCERRADO,
  escalonamentosDoTique,
  JANELA_DA_RAJADA_MS,
  nivelDaEspera,
  planejarAvisos,
  RAJADA_VAZIA,
} from "@/components/admin/atendimento/avisos-da-central";

const pedidos = (n: number, minutos: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `conv-${i}`, minutos }));

describe("avisos agrupados da central de atendimento humano", () => {
  it("um aviso por pedido até o limite; acima dele, um resumo com a contagem", () => {
    expect(agruparAvisos([])).toEqual({ tipo: "nenhum" });
    expect(agruparAvisos(pedidos(AVISOS_INDIVIDUAIS_MAX, 0))).toMatchObject({
      tipo: "individuais",
    });
    expect(agruparAvisos(pedidos(30, 0))).toMatchObject({ tipo: "resumo", quantos: 30 });
  });

  it("rajada espaçada (uma leitura por pedido, a cada 2 s): 3 avisos individuais e o resto num resumo só", () => {
    // teste de quebra do achado do Codex: com só a espera de 1,5 s, cada leitura
    // espaçada tinha 1 pedido e virava um aviso individual
    let estado = RAJADA_VAZIA;
    const tipos: string[] = [];
    let quantos = 0;
    let toques = 0;
    for (let i = 0; i < 20; i++) {
      const plano = planejarAvisos([{ id: `c${i}` }], estado, i * 2_000);
      estado = plano.estado;
      tipos.push(plano.tipo);
      if (plano.tipo === "resumo") {
        quantos = plano.quantos;
        if (plano.tocar) toques++;
      }
    }
    expect(tipos.filter((t) => t === "individuais")).toHaveLength(AVISOS_INDIVIDUAIS_MAX);
    // o resumo conta a rajada inteira (não "1 pedidos" depois dos 3 individuais)
    expect(quantos).toBe(20);
    // som e voz do resumo: uma vez a cada 30 s, não a cada leitura
    expect(toques).toBe(2);
  });

  it("o primeiro resumo depois dos avisos individuais já conta a rajada inteira", () => {
    let estado = RAJADA_VAZIA;
    for (let i = 0; i < AVISOS_INDIVIDUAIS_MAX; i++)
      estado = planejarAvisos([{ id: `c${i}` }], estado, i * 1_000).estado;
    const plano = planejarAvisos([{ id: "quarto" }], estado, 5_000);
    expect(plano).toMatchObject({ tipo: "resumo", quantos: AVISOS_INDIVIDUAIS_MAX + 1 });
  });

  it("a rajada acaba depois de uma janela sem pedido: o próximo volta a ser individual", () => {
    let estado = RAJADA_VAZIA;
    for (let i = 0; i < 6; i++)
      estado = planejarAvisos([{ id: `c${i}` }], estado, i * 1_000).estado;
    const depois = planejarAvisos([{ id: "novo" }], estado, 5_000 + JANELA_DA_RAJADA_MS + 1);
    expect(depois.tipo).toBe("individuais");
    expect(depois.estado.resumidos).toBe(0);
  });

  it("leitura sem pedido novo não avisa nem prolonga a rajada", () => {
    const plano = planejarAvisos([], RAJADA_VAZIA, 1_000);
    expect(plano.tipo).toBe("nenhum");
    expect(plano.estado.ultimo).toBe(Number.NEGATIVE_INFINITY);
  });

  it("30 conversas esperando 5 min no mesmo tique: um grupo só, de nível crítico, e um resumo", () => {
    const escalados = new Map<string, number>();
    const porNivel = escalonamentosDoTique(pedidos(30, 5), (p) => p.minutos, escalados);
    expect([...porNivel.keys()]).toEqual([2]);
    expect(agruparAvisos(porNivel.get(2)!)).toMatchObject({ tipo: "resumo", quantos: 30 });
    // o tique seguinte não repete nada
    expect(escalonamentosDoTique(pedidos(30, 5), (p) => p.minutos, escalados).size).toBe(0);
  });

  it("cada conversa sobe um nível por vez (1, 3, 5 min) e não volta", () => {
    const escalados = new Map<string, number>();
    const um = [{ id: "a", minutos: 0 }];
    expect(escalonamentosDoTique(um, (p) => p.minutos, escalados).size).toBe(0);
    for (const [minutos, nivel] of [
      [1, 0],
      [3, 1],
      [5, 2],
    ] as const) {
      um[0]!.minutos = minutos;
      expect([...escalonamentosDoTique(um, (p) => p.minutos, escalados).keys()]).toEqual([nivel]);
    }
    expect(escalonamentosDoTique(um, (p) => p.minutos, escalados).size).toBe(0);
  });

  it("conversa assumida ou aberta não escala mais", () => {
    const escalados = new Map([["a", ESCALONAMENTO_ENCERRADO]]);
    expect(escalonamentosDoTique([{ id: "a", minutos: 9 }], (p) => p.minutos, escalados).size).toBe(
      0,
    );
  });

  it("níveis pela espera", () => {
    expect([0, 0.9, 1, 2.9, 3, 4.9, 5, 60].map(nivelDaEspera)).toEqual([-1, -1, 0, 0, 1, 1, 2, 2]);
  });

  it("a central usa o agrupamento na leitura em tempo real, no escalonamento e lê a rajada de uma vez", () => {
    // teste de quebra: antes, depois da primeira leitura, cada pedido novo tinha
    // aviso, som e voz próprios, e cada conversa escalava sozinha
    const central = readFileSync("src/components/human-alert-center.tsx", "utf8");
    expect(central).toContain("const novos = pending.filter((p) => !knownRef.current.has(p.id));");
    expect(central.match(/avisarPedidosNovos\(novos\)/g)).toHaveLength(2);
    expect(central).toContain("escalonamentosDoTique(");
    expect(central).toContain('id: "human-crit-resumo"');
    expect(central).toContain("ESPERA_DA_LEITURA_MS");
    expect(central).toContain("planejarAvisos(novos, rajadaRef.current, Date.now())");
    expect(central).not.toMatch(/for \(const p of pending\) \{\s*if \(!knownRef\.current\.has/);
  });
});
