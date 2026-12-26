import { describe, expect, it } from "vitest";

import {
  SEGMENTOS,
  contarClientes,
  contarPorSegmento,
  filtroDaBusca,
  juntarFiltros,
  lerPaginaDeClientes,
  type Cursor,
} from "@/lib/clientes/clientes-da-loja";

/**
 * PostgREST falso, só com o que a F24 usa. Como o de verdade, corta cada
 * resposta em 1000 linhas; contagem `head` devolve o total sem linhas.
 * Entende o filtro de cursor (created_at, id) que o módulo monta; o filtro da
 * busca só é registrado (a sintaxe dele tem teste próprio em busca-segura).
 */
type Linha = Record<string, unknown>;
const CORTE = 1000;

function falso(tabelas: Record<string, Linha[]>) {
  const chamadas: Array<{ tabela: string; or: string[]; head: boolean }> = [];
  const cliente = {
    from(tabela: string) {
      let linhas = [...(tabelas[tabela] ?? [])];
      const registro = { tabela, or: [] as string[], head: false };
      chamadas.push(registro);
      let ordem: Array<{ col: string; asc: boolean }> = [];
      let limite: number | null = null;
      let faixa: [number, number] | null = null;
      const q = {
        select(_cols: string, opcoes?: { head?: boolean }) {
          registro.head = Boolean(opcoes?.head);
          return q;
        },
        eq(col: string, v: unknown) {
          linhas = linhas.filter((l) => l[col] === v);
          return q;
        },
        in(col: string, vs: unknown[]) {
          linhas = linhas.filter((l) => vs.includes(l[col]));
          return q;
        },
        lte(col: string, v: string) {
          linhas = linhas.filter((l) => String(l[col]) <= v);
          return q;
        },
        or(filtro: string) {
          registro.or.push(filtro);
          const c =
            /created_at\.lt\."([^"]+)",and\(created_at\.eq\."[^"]+",id\.lt\."([^"]+)"\)/.exec(
              filtro,
            );
          if (c) {
            const [, quando, id] = c;
            linhas = linhas.filter(
              (l) =>
                String(l.created_at) < quando! ||
                (String(l.created_at) === quando && String(l.id) < id!),
            );
          }
          const s = /ltv\.lt\."([^"]+)",and\(ltv\.eq\."[^"]+",client_id\.gt\."([^"]+)"\)/.exec(
            filtro,
          );
          if (s) {
            const ltv = Number(s[1]);
            const id = s[2]!;
            linhas = linhas.filter(
              (l) => Number(l.ltv) < ltv || (Number(l.ltv) === ltv && String(l.client_id) > id),
            );
          }
          return q;
        },
        order(col: string, o: { ascending: boolean }) {
          ordem = [...ordem, { col, asc: o.ascending }];
          return q;
        },
        limit(n: number) {
          limite = n;
          return q;
        },
        range(a: number, b: number) {
          faixa = [a, b];
          return q;
        },
        then(ok: (r: unknown) => void) {
          if (registro.head) return ok({ data: null, count: linhas.length, error: null });
          const ordenadas = [...linhas].sort((x, y) => {
            for (const { col, asc } of ordem) {
              const a = x[col] as string | number;
              const b = y[col] as string | number;
              if (a === b) continue;
              return (a < b ? -1 : 1) * (asc ? 1 : -1);
            }
            return 0;
          });
          let saida = faixa ? ordenadas.slice(faixa[0], faixa[1] + 1) : ordenadas;
          if (limite !== null) saida = saida.slice(0, limite);
          return ok({ data: saida.slice(0, CORTE), count: null, error: null });
        },
      };
      return q;
    },
  };
  return { cliente: cliente as never, chamadas };
}

const LOJA = "loja-1";
function fichas(n: number, loja = LOJA): Linha[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `c-${String(i).padStart(5, "0")}`,
    shop_id: loja,
    name: `Cliente ${i}`,
    phone: `6199999${String(i).padStart(4, "0")}`,
    email: null,
    loyalty_points: 0,
    cashback_balance: 0,
    total_no_shows: 0,
    // dois a dois no mesmo instante: o desempate pelo id precisa funcionar
    created_at: `2026-01-01T00:00:${String(Math.floor(i / 2) % 60).padStart(2, "0")}.${String(
      Math.floor(i / 120),
    ).padStart(3, "0")}Z`,
  }));
}
function indicadores(fs: Linha[], segmento: (i: number) => string): Linha[] {
  return fs.map((f, i) => ({
    client_id: f.id,
    shop_id: f.shop_id,
    name: f.name,
    phone: f.phone,
    reliability_score: 100,
    ltv: 1000 - (i % 997),
    ticket_medio: 50,
    visits: 3,
    last_visit: "2026-11-01",
    segment: segmento(i),
  }));
}

describe("F24: lerPaginaDeClientes em 'Todos'", () => {
  it("percorre 2500 fichas em páginas de 50 sem repetir nem pular (cursor created_at, id)", async () => {
    const todas = fichas(2500);
    const { cliente } = falso({ clients: todas, client_intelligence: [] });
    const vistos = new Set<string>();
    let cursor: Cursor | null = null;
    let paginas = 0;
    do {
      const p = await lerPaginaDeClientes(
        { shopId: LOJA, segmento: null, busca: "", cursor },
        cliente,
      );
      for (const f of p.fichas) {
        expect(vistos.has(f.id)).toBe(false);
        vistos.add(f.id);
      }
      cursor = p.proximo;
      paginas++;
    } while (cursor && paginas < 100);
    expect(vistos.size).toBe(2500);
    expect(paginas).toBe(50);
  });

  it("os indicadores vêm só das fichas da página, inclusive de quem está fora dos 500 maiores", async () => {
    const todas = fichas(800);
    const { cliente, chamadas } = falso({
      clients: todas,
      client_intelligence: indicadores(todas, () => "ativo"),
    });
    const p = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "", cursor: null },
      cliente,
    );
    expect(p.fichas).toHaveLength(50);
    expect(p.indicadores.map((i) => i.client_id).sort()).toEqual(p.fichas.map((f) => f.id).sort());
    expect(chamadas.filter((c) => c.tabela === "client_intelligence")).toHaveLength(1);
  });

  it("não mistura lojas", async () => {
    const { cliente } = falso({
      clients: [...fichas(3), ...fichas(3, "loja-2").map((f) => ({ ...f, id: `x-${f.id}` }))],
      client_intelligence: [],
    });
    const p = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "", cursor: null },
      cliente,
    );
    expect(p.fichas.every((f) => !f.id.startsWith("x-"))).toBe(true);
  });

  it("busca e cursor vão num .or() só, aninhado", async () => {
    const { cliente, chamadas } = falso({ clients: fichas(120), client_intelligence: [] });
    const p1 = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "Cliente", cursor: null },
      cliente,
    );
    await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "Cliente", cursor: p1.proximo },
      cliente,
    );
    const daSegunda = chamadas.filter((c) => c.tabela === "clients").at(-1)!;
    expect(daSegunda.or).toHaveLength(1);
    expect(daSegunda.or[0]).toMatch(/^and\(or\(name\.ilike\."%Cliente%".*\),or\(created_at\.lt\./);
  });

  it("erro na leitura vira erro, nunca uma lista vazia", async () => {
    const cliente = {
      from: () => {
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "or", "lte", "order", "limit", "in"]) q[m] = () => q;
        q.then = (ok: (r: unknown) => void) => ok({ data: null, error: { message: "falhou" } });
        return q;
      },
    } as never;
    await expect(
      lerPaginaDeClientes({ shopId: LOJA, segmento: null, busca: "", cursor: null }, cliente),
    ).rejects.toThrow(/clientes/);
  });
});

describe("F24: indicadores que falham", () => {
  it("em 'Todos', as fichas ficam e a página avisa que os indicadores falharam", async () => {
    const { cliente: base } = falso({ clients: fichas(5), client_intelligence: [] });
    const cliente = {
      from(tabela: string) {
        if (tabela !== "client_intelligence")
          return (base as { from: (t: string) => unknown }).from(tabela);
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "in"]) q[m] = () => q;
        q.then = (ok: (r: unknown) => void) => ok({ data: null, error: { message: "RLS" } });
        return q;
      },
    } as never;
    const p = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "", cursor: null },
      cliente,
    );
    expect(p.fichas).toHaveLength(5);
    expect(p.indicadores).toHaveLength(0);
    expect(p.indicadoresFalharam).toBe(true);
  });
});

describe("F24: lerPaginaDeClientes num segmento", () => {
  it("pagina pela visão (maior gasto) e traz as fichas só da página", async () => {
    const todas = fichas(130);
    const { cliente } = falso({
      clients: todas,
      client_intelligence: indicadores(todas, () => "vip"),
    });
    const p1 = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: "vip", busca: "", cursor: null },
      cliente,
    );
    expect(p1.indicadores).toHaveLength(50);
    expect(p1.fichas.map((f) => f.id).sort()).toEqual(
      p1.indicadores.map((i) => i.client_id).sort(),
    );
    const ltvs = p1.indicadores.map((i) => Number(i.ltv));
    expect([...ltvs].sort((a, b) => b - a)).toEqual(ltvs);
    const ultimo = p1.indicadores.at(-1)!;
    expect(p1.proximo).toEqual({
      tipo: "segmento",
      ltv: String(ultimo.ltv),
      client_id: ultimo.client_id,
    });
    const p2 = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: "vip", busca: "", cursor: p1.proximo },
      cliente,
    );
    const p3 = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: "vip", busca: "", cursor: p2.proximo },
      cliente,
    );
    expect(p3.indicadores).toHaveLength(30);
    expect(p3.proximo).toBeNull();
  });

  it("a visão muda entre as páginas: nenhum cliente que não mudou é pulado", async () => {
    const todas = fichas(120);
    const visao = indicadores(todas, () => "vip");
    const { cliente } = falso({ clients: todas, client_intelligence: visao });
    const p1 = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: "vip", busca: "", cursor: null },
      cliente,
    );
    // Entre as páginas, dois clientes do TOPO da primeira página passam a ter o
    // menor gasto (vão para o fim). Por posição, tudo subia duas casas e a
    // segunda página pulava dois clientes que não mudaram nada.
    for (const i of p1.indicadores.slice(0, 2)) {
      visao.find((v) => v.client_id === i.client_id)!.ltv = -1;
    }
    const mudaram = new Set(p1.indicadores.slice(0, 2).map((i) => i.client_id));
    const lidos = new Set(p1.indicadores.map((i) => i.client_id));
    let cursor = p1.proximo;
    while (cursor) {
      const p = await lerPaginaDeClientes(
        { shopId: LOJA, segmento: "vip", busca: "", cursor },
        cliente,
      );
      for (const i of p.indicadores) lidos.add(i.client_id);
      cursor = p.proximo;
    }
    for (const v of visao) {
      if (!mudaram.has(v.client_id as string)) expect(lidos.has(v.client_id as string)).toBe(true);
    }
  });
});

describe("F24: contagens", () => {
  it("contarPorSegmento acerta em loja com mais de 1000 clientes (antes parava em 1000)", async () => {
    // 1500 VIP, 700 em risco e 300 novos: 2500 linhas na visão
    const todas = fichas(2500);
    const seg = (i: number) => (i < 1500 ? "vip" : i < 2200 ? "em_risco" : "novo");
    const { cliente, chamadas } = falso({
      clients: todas,
      client_intelligence: indicadores(todas, seg),
    });
    const c = await contarPorSegmento(LOJA, cliente);
    expect(c.vip).toBe(1500);
    expect(c.em_risco).toBe(700);
    expect(c.novo).toBe(300);
    expect(c.frequente).toBe(0);
    expect(Object.keys(c).sort()).toEqual([...SEGMENTOS].sort());
    // contagem no servidor: nenhuma leitura de linhas
    expect(chamadas.every((ch) => ch.head)).toBe(true);
  });

  it("contarClientes devolve o total exato da loja, acima de 1000", async () => {
    const { cliente } = falso({ clients: fichas(2345), client_intelligence: [] });
    expect(await contarClientes({ shopId: LOJA, segmento: null, busca: "" }, cliente)).toBe(2345);
  });
});

describe("F24: filtros", () => {
  it("busca com menos de 2 caracteres não filtra", () => {
    expect(filtroDaBusca("a")).toEqual({ tipo: "semBusca" });
    expect(filtroDaBusca("  ")).toEqual({ tipo: "semBusca" });
    expect(filtroDaBusca("an")).toEqual({
      tipo: "filtro",
      filtro: 'name.ilike."%an%",phone.ilike."%an%"',
    });
  });

  it("um símbolo sozinho também é busca, e não encontra nada; uma letra ainda não busca", () => {
    for (const s of ["%", "(", "!", "_", '"']) expect(filtroDaBusca(s)).toEqual({ tipo: "nada" });
    expect(filtroDaBusca("a")).toEqual({ tipo: "semBusca" });
    expect(filtroDaBusca("7")).toEqual({ tipo: "semBusca" });
  });

  it("busca só com símbolos não encontra nada (nunca a lista inteira)", async () => {
    expect(filtroDaBusca('"()%')).toEqual({ tipo: "nada" });
    const { cliente, chamadas } = falso({ clients: fichas(10), client_intelligence: [] });
    const p = await lerPaginaDeClientes(
      { shopId: LOJA, segmento: null, busca: "()%", cursor: null },
      cliente,
    );
    expect(p.fichas).toHaveLength(0);
    expect(await contarClientes({ shopId: LOJA, segmento: null, busca: "()%" }, cliente)).toBe(0);
    expect(chamadas).toHaveLength(0);
  });

  it("dígitos dentro de um nome não viram busca de telefone", () => {
    const nome = filtroDaBusca("Cliente 24");
    expect(nome.tipo === "filtro" && nome.filtro).not.toContain('phone.ilike."%24%"');
    const telefone = filtroDaBusca("(61) 9999-8888");
    expect(telefone.tipo === "filtro" && telefone.filtro).toContain('phone.ilike."%6199998888%"');
  });

  it("juntarFiltros: um filtro passa direto; dois viram and(or(),or())", () => {
    expect(juntarFiltros(null, null)).toBeNull();
    expect(juntarFiltros("a.eq.1", null)).toBe("a.eq.1");
    expect(juntarFiltros("a.eq.1", "b.eq.2")).toBe("and(or(a.eq.1),or(b.eq.2))");
  });
});
