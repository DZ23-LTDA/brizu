/**
 * O mock único do Supabase (tests/setup/supabase-mock.ts) se comporta como o
 * PostgREST nos pontos em que os testes de comportamento confiam — senão um
 * falso verde num teste vira falso verde em todos os que usam o mock.
 */
import { describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const linhas = () => [
  { id: 1, loja: "a", status: "active", criado: "2026-12-10T12:00:00Z", nota: null },
  { id: 2, loja: "a", status: "incomplete", criado: "2026-12-10T00:00:00.000Z", nota: 5 },
  { id: 3, loja: "b", status: "canceled", criado: "2026-12-01T00:00:00Z", nota: 1 },
];
const ids = (r: { data: unknown }) => ((r.data ?? []) as Array<{ id: number }>).map((l) => l.id);

// o mock tipa o encadeamento de forma aberta (serve a qualquer tabela); aqui um
// tipo local deixa o TypeScript acompanhar as chamadas
type Resposta = { data: unknown; error: { code?: string } | null; count?: number | null };
type Q = PromiseLike<Resposta> & {
  select(c?: string, o?: { count?: string; head?: boolean }): Q;
  eq(c: string, v: unknown): Q;
  neq(c: string, v: unknown): Q;
  gt(c: string, v: unknown): Q;
  like(c: string, v: string): Q;
  ilike(c: string, v: string): Q;
  is(c: string, v: unknown): Q;
  in(c: string, v: unknown[]): Q;
  not(c: string, op: string, v: unknown): Q;
  or(e: string): Q;
  order(c: string, o?: { ascending?: boolean }): Q;
  range(a: number, b: number): Q;
  limit(n: number): Q;
  abortSignal(s: AbortSignal): Q;
  insert(d: unknown): Q;
  update(d: unknown): Q;
  upsert(d: unknown, o?: unknown): Q;
  delete(o?: { count?: string }): Q;
  single(): Promise<Resposta>;
  maybeSingle(): Promise<Resposta>;
};
const de = (sb: ReturnType<typeof makeSupabaseMock>, t: string) => sb.from(t) as unknown as Q;

describe("filtros como o PostgREST", () => {
  it("like/ilike como no Postgres: % e _ são curingas, o resto é literal, NULL nunca casa", async () => {
    const sb = makeSupabaseMock({
      t: [
        { id: 1, r: "gcal:ev1" },
        { id: 2, r: "GCAL:ev2" },
        { id: 3, r: "almoço" },
        { id: 4, r: null },
        { id: 5, r: "gcal.x" },
        { id: 6, r: "gcalAx" },
        { id: 7, r: "100%" },
      ],
    });
    expect(ids(await de(sb, "t").select().like("r", "gcal:%"))).toEqual([1]);
    expect(ids(await de(sb, "t").select().ilike("r", "gcal:%"))).toEqual([1, 2]);
    // "." é literal (não é curinga de regex); "_" é exatamente um caractere
    expect(ids(await de(sb, "t").select().like("r", "gcal.%"))).toEqual([5]);
    expect(ids(await de(sb, "t").select().like("r", "gcal_x"))).toEqual([5, 6]);
    // \\% escapa o curinga
    expect(ids(await de(sb, "t").select().like("r", "100\\%"))).toEqual([7]);
    expect(ids(await de(sb, "t").select().like("r", "%"))).toEqual([1, 2, 3, 5, 6, 7]);
    // o PostgREST aceita * como sinônimo de %
    expect(ids(await de(sb, "t").select().like("r", "gcal:*"))).toEqual([1]);
  });

  it("coluna JSON (->> texto, -> valor) e coluna de relação embutida (rel.col)", async () => {
    const sb = makeSupabaseMock({
      t: [
        { id: 1, payload: { conversa: "c1", n: 5, sub: { x: 1 } }, rel: { ativo: true } },
        { id: 2, payload: { conversa: "c2", n: 7 }, rel: { ativo: false } },
        { id: 3, payload: null, rel: null },
        { id: 4, payload: { conversa: "c1" }, rel: [{ ativo: false }, { ativo: true }] },
      ],
    });
    expect(ids(await de(sb, "t").select().eq("payload->>conversa", "c1"))).toEqual([1, 4]);
    // ->> é texto: o número vira "5"
    expect(ids(await de(sb, "t").select().eq("payload->>n", "5"))).toEqual([1]);
    expect(ids(await de(sb, "t").select().eq("payload->n", 7))).toEqual([2]);
    // relação com !inner: objeto ou lista (casa se algum item casar); nula nunca casa
    const inner = () => de(sb, "t").select("id, rel!inner(ativo)");
    expect(ids(await inner().eq("rel.ativo", true))).toEqual([1, 4]);
    expect(ids(await inner().eq("rel.ativo", false))).toEqual([2, 4]);
    // sem !inner o PostgREST filtra só o embutido: a linha-mãe fica
    expect(ids(await de(sb, "t").select("id, rel(ativo)").eq("rel.ativo", true))).toEqual([
      1, 2, 3, 4,
    ]);
    // o embutido devolvido vem filtrado: lista só com os itens que casam,
    // objeto que não casa vira null
    const semInner = await de(sb, "t").select("id, rel(ativo)").eq("rel.ativo", true);
    expect((semInner.data as Array<{ rel: unknown }>).map((l) => l.rel)).toEqual([
      { ativo: true },
      null,
      null,
      [{ ativo: true }],
    ]);
    const comInner = await inner().eq("rel.ativo", false);
    expect((comInner.data as Array<{ rel: unknown }>).map((l) => l.rel)).toEqual([
      { ativo: false },
      [{ ativo: false }],
    ]);
    // a tabela continua intacta
    expect(sb.tabelas.t![3]!.rel).toEqual([{ ativo: false }, { ativo: true }]);
    // ->> de objeto/array: o texto canônico do jsonb não é reproduzido, falha alto
    await expect(
      Promise.resolve(de(sb, "t").select().eq("payload->>sub", '{"x": 1}')),
    ).rejects.toThrow("JSON objeto/array");
    // relação não embutida no select: erro do PostgREST, não filtro ignorado
    const semRel = await de(sb, "t").select("id").eq("rel.ativo", true);
    expect(semRel.error?.code).toBe("PGRST108");
    // caminho JSON fora do suportado falha alto (não vira filtro vazio)
    for (const col of ["payload->sub->>x", "payload->>0", "payload->>conversa-id"]) {
      const r = await de(sb, "t").select().eq(col, "1");
      expect(r.error?.code, col).toBe("MOCK");
    }
    // JSON array com chave de texto: NULL no Postgres (não casa eq, casa is null)
    const comArray = makeSupabaseMock({ a: [{ id: 1, payload: [{ conversa: "c1" }] }] });
    expect(ids(await de(comArray, "a").select().eq("payload->>conversa", "c1"))).toEqual([]);
    expect(ids(await de(comArray, "a").select().is("payload->>conversa", null))).toEqual([1]);
    // JSON sobre coluna escalar: erro de tipo no Postgres, falha alto no mock
    await expect(Promise.resolve(de(sb, "t").select().eq("id->>x", "1"))).rejects.toThrow(
      "não é JSON",
    );
  });

  it("rel.col e JSON em or/not, relação com apelido e fixture sem o embutido: falham alto, nunca filtro ignorado", async () => {
    for (const gravar of [false, true]) {
      const sb = makeSupabaseMock(
        {
          t: [
            { id: 1, payload: { a: "x", o: { k: 1 } }, rel: { ativo: true } },
            { id: 2, payload: null },
          ],
        },
        { gravar },
      );
      const sel = () => de(sb, "t").select("id, rel!inner(ativo)");
      for (const q of [
        sel().or("rel.ativo.eq.true,id.eq.1"),
        sel().not("rel.ativo", "eq", true),
        sel().or("payload->>a.eq.x"),
        sel().not("payload->>a", "eq", "x"),
        de(sb, "t").select("id, r:rel!inner(ativo)").eq("rel.ativo", true),
      ]) {
        expect((await q).error?.code, String(gravar)).toBe("MOCK");
      }
      // relação em or com qualquer operador (inclusive not.op e cs) e relação aninhada
      for (const q of [
        sel().or("rel.ativo.not.eq.true"),
        sel().or("rel.tags.cs.{x}"),
        sel().eq("rel.sub.ativo", true),
      ]) {
        expect((await q).error?.code, String(gravar)).toBe("MOCK");
      }
      // or/not comuns continuam valendo (sem falso positivo de "col.not.op")
      const comum = await de(sb, "t").select().or("id.not.eq.1,id.eq.1");
      expect(ids(comum)).toEqual([1, 2]);
      // a linha 2 não traz "rel": erro de fixture, não "relação nula" (com e sem !inner)
      for (const q of [sel(), de(sb, "t").select("id, rel(ativo)")]) {
        await expect(Promise.resolve(q.eq("rel.ativo", true))).rejects.toThrow(
          'não traz a relação embutida "rel"',
        );
      }
      // "->" de objeto/array não é comparado por valor: falha alto
      await expect(
        Promise.resolve(de(sb, "t").select().eq("payload->o", { k: 1 })),
      ).rejects.toThrow("JSON objeto/array");
    }
  });

  it("!inner em lista: UM MESMO item casa todos os filtros; coluna array da relação é comparada inteira", async () => {
    const sb = makeSupabaseMock({
      lojas: [
        // confirmado em outra data e cancelado na data: nenhum item casa os dois
        {
          id: 1,
          ags: [
            { status: "confirmed", dia: "d1" },
            { status: "canceled", dia: "d2" },
          ],
        },
        { id: 2, ags: [{ status: "confirmed", dia: "d2" }] },
        { id: 3, ags: { tags: ["x", "y"] } },
      ],
    });
    const r = await de(sb, "lojas")
      .select("id, ags!inner(status, dia)")
      .eq("ags.status", "confirmed")
      .eq("ags.dia", "d2");
    expect(ids(r)).toEqual([2]);
    // tags é coluna array do item, não lista de itens: "x" não casa ["x", "y"]
    const t = await de(sb, "lojas").select("id, ags!inner(tags)").in("id", [3]).eq("ags.tags", "x");
    expect(ids(t)).toEqual([]);
  });

  it("rel.col com o esquema da tabela embutida declarado: coluna inexistente dá 42703", async () => {
    const sb = makeSupabaseMock(
      { t: [{ id: 1, rel: { ativo: true } }] },
      { colunas: { t: ["id", "rel"], rel: ["ativo"] } },
    );
    const ok = await de(sb, "t").select("id, rel!inner(ativo)").eq("rel.ativo", true);
    expect(ok.error).toBeNull();
    const erro = await de(sb, "t").select("id, rel!inner(ativo)").eq("rel.ativa", true);
    expect(erro.error?.code).toBe("42703");
  });

  it("like: _ é UM caractere mesmo fora do plano básico (emoji)", async () => {
    const sb = makeSupabaseMock({ t: [{ id: 1, r: "a\u{1F600}b" }] });
    expect(ids(await de(sb, "t").select().like("r", "a_b"))).toEqual([1]);
    expect(ids(await de(sb, "t").select().like("r", "a__b"))).toEqual([]);
  });

  it("NULL nunca satisfaz eq/neq/gt; só is", async () => {
    const sb = makeSupabaseMock({ t: linhas() });
    expect(ids(await de(sb, "t").select().neq("nota", 5))).toEqual([3]);
    expect(ids(await de(sb, "t").select().gt("nota", 0))).toEqual([2, 3]);
    expect(ids(await de(sb, "t").select().is("nota", null))).toEqual([1]);
  });

  it("datas ISO comparadas pelo instante (com e sem milissegundos)", async () => {
    const sb = makeSupabaseMock({ t: linhas() });
    expect(ids(await de(sb, "t").select().eq("criado", "2026-12-10T12:00:00.000Z"))).toEqual([1]);
    expect(ids(await de(sb, "t").select().gt("criado", "2026-12-05T00:00:00Z"))).toEqual([1, 2]);
  });

  it("or com and(...) aninhado, not e in", async () => {
    const sb = makeSupabaseMock({ t: linhas() });
    const r = await de(sb, "t")
      .select()
      .or("status.in.(active,canceled),and(status.eq.incomplete,criado.gt.2026-12-09T00:00:00Z)");
    expect(ids(r)).toEqual([1, 2, 3]);
    const r2 = await de(sb, "t")
      .select()
      .or("and(status.eq.incomplete,criado.gt.2026-12-11T00:00:00Z)");
    expect(ids(r2)).toEqual([]);
    expect(ids(await de(sb, "t").select().not("loja", "eq", "a"))).toEqual([3]);
  });

  it("order (NULL por último no ASC), range e limit", async () => {
    const sb = makeSupabaseMock({ t: linhas() });
    expect(ids(await de(sb, "t").select().order("nota"))).toEqual([3, 2, 1]);
    expect(ids(await de(sb, "t").select().order("id", { ascending: false }).range(1, 2))).toEqual([
      2, 1,
    ]);
    expect(ids(await de(sb, "t").select().order("id").limit(1))).toEqual([1]);
  });

  it("modo estrito: filtro textual não suportado falha (não some em silêncio)", async () => {
    const sb = makeSupabaseMock({ t: linhas() }, { gravar: true });
    const r = await de(sb, "t").select().or("nome.ilike.%ana%");
    expect(r.error).toMatchObject({ code: "MOCK" });
  });
});

describe("modo estrito: forma do resultado", () => {
  it("o select recorta às colunas pedidas e usa o apelido como chave", async () => {
    const sb = makeSupabaseMock({ t: linhas() }, { gravar: true });
    const r = await de(sb, "t").select("id, situacao:status").eq("id", 1).maybeSingle();
    expect(r.data).toEqual({ id: 1, situacao: "active" });
    // cast é aceito (o valor não é convertido)
    expect((await de(sb, "t").select("id::text").eq("id", 2).maybeSingle()).data).toEqual({
      id: 2,
    });
    // "*" e relação embutida devolvem a linha inteira
    expect(
      Object.keys((await de(sb, "t").select("*").eq("id", 1).maybeSingle()).data as object),
    ).toHaveLength(5);
    // gravação com .select("coluna") devolve só ela
    const g = await de(sb, "t")
      .insert({ id: 9, loja: "c", status: "x" })
      .select("id")
      .maybeSingle();
    expect(g.data).toEqual({ id: 9 });
  });

  it("legado (sem gravar) devolve a linha inteira, como antes", async () => {
    const sb = makeSupabaseMock({ t: linhas() });
    const r = await de(sb, "t").select("id").eq("id", 1).maybeSingle();
    expect(r.data).toMatchObject({ id: 1, loja: "a" });
  });
});

describe("modo estrito", () => {
  it("tabela não declarada: 42P01; RPC sem handler: PGRST202", async () => {
    const sb = makeSupabaseMock({}, { gravar: true });
    expect((await de(sb, "nao_existe").select()).error).toMatchObject({ code: "42P01" });
    expect((await sb.rpc("nao_existe")).error).toMatchObject({ code: "PGRST202" });
  });

  it("cardinalidade: single com 0 ou várias linhas e maybeSingle com várias dão PGRST116", async () => {
    const sb = makeSupabaseMock({ t: linhas() }, { gravar: true });
    expect((await de(sb, "t").select().eq("loja", "z").single()).error).toMatchObject({
      code: "PGRST116",
    });
    expect((await de(sb, "t").select().eq("loja", "a").maybeSingle()).error).toMatchObject({
      code: "PGRST116",
    });
    expect((await de(sb, "t").select().eq("loja", "z").maybeSingle()).data).toBeNull();
  });

  it("colunas declaradas: coluna inexistente em filtro, order, or ou gravação dá 42703", async () => {
    const sb = makeSupabaseMock(
      { t: linhas() },
      { gravar: true, colunas: { t: ["id", "loja", "status", "criado", "nota"] } },
    );
    for (const r of [
      await de(sb, "t").select().eq("lojaa", "a"),
      await de(sb, "t").select().in("statu", ["active"]),
      await de(sb, "t").select().order("criadoo"),
      await de(sb, "t").select().or("loja.eq.a,statuss.eq.x"),
      await de(sb, "t").insert({ id: 9, inexistente: 1 }).select(),
    ]) {
      expect(r.error).toMatchObject({ code: "42703" });
    }
    expect((await de(sb, "t").select().eq("loja", "a")).error).toBeNull();
    expect(sb.tabelas.t).toHaveLength(3);
  });

  it("colunas declaradas: projeção do select também é conferida (alias e relação à parte)", async () => {
    const sb = makeSupabaseMock(
      { t: linhas() },
      { gravar: true, colunas: { t: ["id", "loja", "status", "criado", "nota"] } },
    );
    expect((await de(sb, "t").select("id, loja_inexistente")).error).toMatchObject({
      code: "42703",
    });
    expect((await de(sb, "t").select("apelido:lojaa")).error).toMatchObject({ code: "42703" });
    // .not com coluna inexistente também
    expect((await de(sb, "t").select().not("inexistente", "is", null)).error).toMatchObject({
      code: "42703",
    });
    for (const ok of [
      "*",
      "id, loja",
      "apelido:loja",
      "id, shops(name)",
      "id, dono:profiles!fk(nome)",
    ]) {
      expect((await de(sb, "t").select(ok)).error, ok).toBeNull();
    }
  });

  it("chave única (inclusive dentro do lote) e padrões do banco", async () => {
    const sb = makeSupabaseMock(
      { t: [] },
      { gravar: true, unicas: { t: ["k"] }, padroes: { t: { ativo: true } } },
    );
    expect((await de(sb, "t").insert([{ k: 1 }, { k: 1 }])).error).toMatchObject({
      code: "23505",
    });
    expect(sb.tabelas.t).toEqual([]);
    await de(sb, "t").insert({ k: 2 });
    expect(sb.tabelas.t).toEqual([{ ativo: true, k: 2 }]);
    expect((await de(sb, "t").insert({ k: 2 })).error).toMatchObject({ code: "23505" });
  });

  it("upsert: coluna de conflito ausente nunca casa (vira linha nova)", async () => {
    const sb = makeSupabaseMock({ t: [{ nome: "x" }] }, { gravar: true });
    await de(sb, "t").upsert({ nome: "y" });
    expect(sb.tabelas.t).toEqual([{ nome: "x" }, { nome: "y" }]);
  });

  it("upsert com ignoreDuplicates (ON CONFLICT DO NOTHING): a existente fica e não conta", async () => {
    const sb = makeSupabaseMock({ t: [{ k: 1, v: "velho" }] }, { gravar: true });
    const r = await de(sb, "t").upsert(
      [
        { k: 1, v: "novo" },
        { k: 2, v: "outro" },
      ],
      { onConflict: "k", ignoreDuplicates: true, count: "exact" },
    );
    expect(r).toMatchObject({ error: null, count: 1 });
    expect(sb.tabelas.t).toEqual([
      { k: 1, v: "velho" },
      { k: 2, v: "outro" },
    ]);
    // sem ignoreDuplicates: DO UPDATE
    await de(sb, "t").upsert({ k: 1, v: "novo" }, { onConflict: "k" });
    expect(sb.tabelas.t![0]).toEqual({ k: 1, v: "novo" });
  });

  it.each([
    ["chave nova repetida", [] as Array<Record<string, unknown>>],
    ["chave existente repetida", [{ k: 1, v: "velho" }]],
  ])(
    "DO UPDATE com %s no mesmo lote: 21000 mesmo sem unicas, e nada é gravado",
    async (_nome, iniciais) => {
      const sb = makeSupabaseMock({ t: iniciais.map((l) => ({ ...l })) }, { gravar: true });
      const r = await de(sb, "t").upsert(
        [
          { k: 1, v: "a" },
          { k: 2, v: "b" },
          { k: 1, v: "c" },
        ],
        { onConflict: "k" },
      );
      expect(r).toEqual({
        data: null,
        error: {
          code: "21000",
          message: "ON CONFLICT DO UPDATE command cannot affect row a second time",
        },
      });
      expect(sb.tabelas.t).toEqual(iniciais);
    },
  );

  it("DO UPDATE sem repetição no lote segue atualizando; chave nula nunca repete", async () => {
    const sb = makeSupabaseMock({ t: [{ k: 1, v: "velho" }] }, { gravar: true });
    const r = await de(sb, "t").upsert(
      [
        { k: 1, v: "novo" },
        { k: null, v: "x" },
        { k: null, v: "y" },
      ],
      { onConflict: "k" },
    );
    expect(r.error).toBeNull();
    expect(sb.tabelas.t).toEqual([
      { k: 1, v: "novo" },
      { k: null, v: "x" },
      { k: null, v: "y" },
    ]);
  });

  it("onConflict sem índice único que corresponda: 42P10 quando as chaves são declaradas", async () => {
    const sb = makeSupabaseMock({ t: [] }, { gravar: true, unicas: { t: [["a"], ["b", "c"]] } });
    const erro42P10 = {
      data: null,
      error: {
        code: "42P10",
        message:
          "there is no unique or exclusion constraint matching the ON CONFLICT specification",
      },
    };
    // parte de uma chave, chave inexistente ou colunas a mais: recusado
    expect(await de(sb, "t").upsert({ b: 1, c: 2 }, { onConflict: "b" })).toEqual(erro42P10);
    expect(await de(sb, "t").upsert({ d: 1 }, { onConflict: "d" })).toEqual(erro42P10);
    expect(await de(sb, "t").upsert({ a: 1, b: 2 }, { onConflict: "a,b" })).toEqual(erro42P10);
    expect(sb.tabelas.t).toEqual([]);
    // uma chave declarada (em qualquer ordem) ou a chave primária: aceito
    expect((await de(sb, "t").upsert({ b: 1, c: 2 }, { onConflict: "c, b" })).error).toBeNull();
    expect((await de(sb, "t").upsert({ a: 9 }, { onConflict: "a" })).error).toBeNull();
    expect((await de(sb, "t").upsert({ id: 5 })).error).toBeNull();
    // DO NOTHING também exige o índice
    expect(await de(sb, "t").upsert({ d: 1 }, { onConflict: "d", ignoreDuplicates: true })).toEqual(
      erro42P10,
    );
  });

  it("várias chaves únicas: repetir qualquer uma delas dá 23505", async () => {
    const sb = makeSupabaseMock(
      { t: [{ id: 1, a: "x", b: 1, c: 1 }] },
      { gravar: true, unicas: { t: [["a"], ["b", "c"]] } },
    );
    expect((await de(sb, "t").insert({ id: 2, a: "x", b: 2, c: 2 })).error).toMatchObject({
      code: "23505",
    });
    expect((await de(sb, "t").insert({ id: 3, a: "y", b: 1, c: 1 })).error).toMatchObject({
      code: "23505",
    });
    expect((await de(sb, "t").insert({ id: 4, a: "z", b: 1, c: 2 })).error).toBeNull();
  });

  it("DO UPDATE que colide com OUTRA chave única: 23505 e nada muda", async () => {
    const iniciais = [
      { id: 1, a: 1, b: 1 },
      { id: 2, a: 2, b: 2 },
    ];
    const sb = makeSupabaseMock(
      { t: iniciais.map((l) => ({ ...l })) },
      { gravar: true, unicas: { t: [["a"], ["b"]] } },
    );
    const r = await de(sb, "t").upsert({ a: 1, b: 2 }, { onConflict: "a" });
    expect(r.error).toMatchObject({ code: "23505" });
    expect(sb.tabelas.t).toEqual(iniciais);
  });

  it("atualização e inserção do mesmo lote que colidem entre si: 23505 e nada muda", async () => {
    const sb = makeSupabaseMock(
      { t: [{ id: 1, a: 1, b: 1 }] },
      { gravar: true, unicas: { t: [["a"], ["b"]] } },
    );
    const r = await de(sb, "t").upsert(
      [
        { a: 1, b: 9 },
        { a: 2, b: 9 },
      ],
      { onConflict: "a" },
    );
    expect(r.error).toMatchObject({ code: "23505" });
    expect(sb.tabelas.t).toEqual([{ id: 1, a: 1, b: 1 }]);
  });

  it("21000 vale também quando a chave repetida vem do DEFAULT", async () => {
    const sb = makeSupabaseMock(
      { t: [] },
      { gravar: true, unicas: { t: ["k"] }, padroes: { t: { k: "mesmo" } } },
    );
    const r = await de(sb, "t").upsert([{ v: "a" }, { v: "b" }], { onConflict: "k" });
    expect(r.error).toMatchObject({ code: "21000" });
    expect(sb.tabelas.t).toEqual([]);
  });

  it("troca de valores dentro do lote: 23505 como no Postgres (confere linha a linha)", async () => {
    const iniciais = [
      { id: 1, a: 1, b: 1 },
      { id: 2, a: 2, b: 2 },
    ];
    const sb = makeSupabaseMock(
      { t: iniciais.map((l) => ({ ...l })) },
      { gravar: true, unicas: { t: [["a"], ["b"]] } },
    );
    // no fim ficaria válido (b trocado), mas a 1ª linha já repete o b da 2ª
    const r = await de(sb, "t").upsert(
      [
        { a: 1, b: 2 },
        { a: 2, b: 1 },
      ],
      { onConflict: "a" },
    );
    expect(r.error).toMatchObject({ code: "23505" });
    expect(sb.tabelas.t).toEqual(iniciais);
  });

  it("com chaves declaradas, o id também é único (insert e DO UPDATE)", async () => {
    const sb = makeSupabaseMock({ t: [{ id: 1, a: 1 }] }, { gravar: true, unicas: { t: [["a"]] } });
    expect((await de(sb, "t").insert({ id: 1, a: 2 })).error).toMatchObject({ code: "23505" });
    expect((await de(sb, "t").insert({ id: 2, a: 2 })).error).toBeNull();
    // atualizar a linha a=2 para o id da outra
    expect((await de(sb, "t").upsert({ a: 2, id: 1 }, { onConflict: "a" })).error).toMatchObject({
      code: "23505",
    });
    expect(sb.tabelas.t).toEqual([
      { id: 1, a: 1 },
      { id: 2, a: 2 },
    ]);
  });

  it("NULL nunca repete numa chave única (NULLS DISTINCT)", async () => {
    const sb = makeSupabaseMock({ t: [] }, { gravar: true, unicas: { t: ["a"] } });
    expect((await de(sb, "t").insert([{ a: null }, { a: null }])).error).toBeNull();
    expect(sb.tabelas.t).toHaveLength(2);
  });

  it("onConflict com coluna repetida vale como conjunto; unicas vazio não é chave", async () => {
    const sb = makeSupabaseMock(
      { t: [], u: [{ k: 1 }] },
      { gravar: true, unicas: { t: [["a"], ["a", "b"]], u: [] } },
    );
    // "a, a" é a chave (a), não (a, b)
    expect((await de(sb, "t").upsert({ a: 1, b: 1 }, { onConflict: "a, a" })).error).toBeNull();
    expect((await de(sb, "t").upsert({ a: 1, b: 2 }, { onConflict: "a,a" })).error).toBeNull();
    expect(sb.tabelas.t).toEqual([{ a: 1, b: 2 }]);
    // sem chave declarada: insert repetido passa e onConflict qualquer é aceito
    expect((await de(sb, "u").insert({ k: 1 })).error).toBeNull();
    expect((await de(sb, "u").upsert({ k: 2 }, { onConflict: "k" })).error).toBeNull();
  });

  it("sem unicas o mock não conhece os índices: qualquer onConflict é aceito", async () => {
    const sb = makeSupabaseMock({ t: [] }, { gravar: true });
    expect((await de(sb, "t").upsert({ d: 1 }, { onConflict: "d" })).error).toBeNull();
  });

  it("ignoreDuplicates com a chave repetida DENTRO do lote: fica a primeira, sem 23505", async () => {
    const sb = makeSupabaseMock({ t: [] }, { gravar: true, unicas: { t: ["k"] } });
    const r = await de(sb, "t").upsert(
      [
        { k: 1, v: "primeira" },
        { k: 1, v: "repetida" },
        { k: 2, v: "outra" },
      ],
      { onConflict: "k", ignoreDuplicates: true, count: "exact" },
    );
    expect(r).toMatchObject({ error: null, count: 2 });
    expect(sb.tabelas.t).toEqual([
      { k: 1, v: "primeira" },
      { k: 2, v: "outra" },
    ]);
    // sem ignoreDuplicates a mesma repetição é violação de chave única
    const sem = await de(sb, "t").insert([
      { k: 3, v: "a" },
      { k: 3, v: "b" },
    ]);
    expect(sem.error).toMatchObject({ code: "23505" });
  });

  it("vazios: a operação não confirma nada e nada é gravado", async () => {
    const sb = makeSupabaseMock({ t: [] }, { gravar: true, vazios: ["t.insert"] });
    expect(await de(sb, "t").insert({ k: 1 }).select().maybeSingle()).toEqual({
      data: null,
      error: null,
    });
    expect(sb.tabelas.t).toEqual([]);
  });

  it("cópias: mexer no resultado não mexe na tabela", async () => {
    const sb = makeSupabaseMock({ t: [{ id: 1, tags: ["a"] }] }, { gravar: true });
    const r = await de(sb, "t").select().eq("id", 1).maybeSingle();
    (r.data as { tags: string[] }).tags.push("b");
    expect(sb.tabelas.t).toEqual([{ id: 1, tags: ["a"] }]);
  });
  it("abortSignal: sinal já abortado faz a operação falhar sem ler nem gravar", async () => {
    const sb = makeSupabaseMock({ t: [{ id: 1 }] }, { gravar: true });
    const vivo = new AbortController();
    expect(ids(await de(sb, "t").select().abortSignal(vivo.signal))).toEqual([1]);
    const morto = new AbortController();
    morto.abort();
    const r = await de(sb, "t").select().abortSignal(morto.signal);
    expect(r.data).toBeNull();
    expect(r.error).not.toBeNull();
    await de(sb, "t").update({ id: 2 }).eq("id", 1).abortSignal(morto.signal);
    expect(sb.tabelas.t).toEqual([{ id: 1 }]);
  });
  it("rpc(...).abortSignal: sinal vivo executa; já abortado falha sem chamar o handler", async () => {
    const handler = vi.fn(() => 7);
    const sb = makeSupabaseMock({}, { gravar: true, rpc: { conta: handler } });
    const vivo = new AbortController();
    expect(await sb.rpc("conta", { a: 1 }).abortSignal(vivo.signal)).toEqual({
      data: 7,
      error: null,
    });
    const morto = new AbortController();
    morto.abort();
    const r = await sb.rpc("conta", { a: 2 }).abortSignal(morto.signal);
    expect(r.data).toBeNull();
    expect(r.error?.message).toMatch(/abort/i);
    expect(handler).toHaveBeenCalledTimes(1);
    // a chamada fica registrada mesmo abortada (como o pedido que saiu)
    expect(sb.chamadasRpc.map((c) => c.args)).toEqual([{ a: 1 }, { a: 2 }]);
    // sem abortSignal continua um await comum
    expect(await sb.rpc("conta")).toEqual({ data: 7, error: null });
    // encadeado depois da execução: erro alto, não sucesso silencioso
    const tarde = sb.rpc("conta");
    await tarde;
    expect(() => tarde.abortSignal(morto.signal)).toThrow(/abortSignal tardio/);
  });
  it("rpc abortado DURANTE o handler: o efeito fica, mas quem chamou recebe o abort", async () => {
    const prazo = new AbortController();
    let gravado = 0;
    const sb = makeSupabaseMock(
      {},
      {
        gravar: true,
        rpc: {
          lento: async () => {
            gravado++;
            prazo.abort(); // o prazo estoura com o banco já trabalhando
            return "ok";
          },
        },
      },
    );
    const r = await sb.rpc("lento").abortSignal(prazo.signal);
    expect(r.data).toBeNull();
    expect(r.error?.message).toMatch(/abort/i);
    expect(gravado).toBe(1);
  });
  it("count: select com head devolve só o total (sem range/limit); delete conta as apagadas", async () => {
    const sb = makeSupabaseMock({ t: linhas() }, { gravar: true });
    const c = await de(sb, "t")
      .select("id", { count: "exact", head: true })
      .eq("loja", "a")
      .limit(1);
    expect(c).toEqual({ data: null, error: null, count: 2 });
    const comLinhas = await de(sb, "t").select("id", { count: "exact" }).range(0, 0);
    expect(comLinhas.count).toBe(3);
    expect(ids(comLinhas)).toEqual([1]);
    const sem = await de(sb, "t").select("id");
    expect(sem.count).toBeUndefined();
    const d = await de(sb, "t").delete({ count: "exact" }).eq("loja", "a");
    expect(d).toEqual({ data: null, error: null, count: 2 });
    expect(sb.tabelas.t!.map((l) => l.id)).toEqual([3]);
  });
});
