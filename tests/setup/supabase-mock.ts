/**
 * Mock chainable estilo PostgREST/supabase-js para testes unitários.
 *
 * Uso:
 *   const sb = makeSupabaseMock({
 *     business_hours: [{ weekday: 1, opens_at: "09:00", closes_at: "19:00", closed: false, ... }],
 *     professionals: [{ id: "p1", name: "Ana" }],
 *     appointments: [],
 *     barber_schedule_blocks: [],
 *   });
 *   vi.doMock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: sb }));
 *
 * Os métodos `.select/.eq/.gte/.lte/.not/.in/.order/.limit/.range` apenas
 * encadeiam. A resolução acontece quando o builder é "await"ado (thenable)
 * ou quando .maybeSingle/.single/.then são chamados explicitamente.
 *
 * Filtros mínimos aplicados: eq, gte, lte, in. Demais filtros são ignorados —
 * passe fixtures já no formato esperado pelo teste.
 */
export type TableFixtures = Record<string, Array<Record<string, unknown>>>;

type Filter = (row: Record<string, unknown>) => boolean;

function applyFilters(rows: Array<Record<string, unknown>>, filters: Filter[]) {
  return rows.filter((r) => filters.every((f) => f(r)));
}

function makeBuilder(table: string, fixtures: TableFixtures) {
  const filters: Filter[] = [];
  let limit: number | undefined;

  const resolve = (): { data: Array<Record<string, unknown>>; error: null } => {
    const rows = applyFilters(fixtures[table] ?? [], filters);
    return { data: limit != null ? rows.slice(0, limit) : rows, error: null };
  };
  const resolveSingle = () => {
    const { data } = resolve();
    return { data: data[0] ?? null, error: null };
  };

  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return builder;
    },
    gte: (col: string, val: unknown) => {
      filters.push((r) => (r[col] as number | string) >= (val as number | string));
      return builder;
    },
    lte: (col: string, val: unknown) => {
      filters.push((r) => (r[col] as number | string) <= (val as number | string));
      return builder;
    },
    gt: (col: string, val: unknown) => {
      filters.push((r) => (r[col] as number | string) > (val as number | string));
      return builder;
    },
    lt: (col: string, val: unknown) => {
      filters.push((r) => (r[col] as number | string) < (val as number | string));
      return builder;
    },
    not: () => builder,
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));
      return builder;
    },
    or: () => builder,
    order: () => builder,
    range: () => builder,
    update: () => builder,
    insert: () => builder,
    upsert: () => builder,
    limit: (n: number) => {
      limit = n;
      return builder;
    },
    maybeSingle: async () => resolveSingle(),
    single: async () => resolveSingle(),
    // thenable: permite `await builder` resolver como lista
    then: (onF: (v: ReturnType<typeof resolve>) => unknown) => Promise.resolve(resolve()).then(onF),
  };
  return builder;
}

export function makeSupabaseMock(fixtures: TableFixtures) {
  return {
    from: (table: string) => makeBuilder(table, fixtures),
    rpc: async () => ({ data: null, error: null }),
  };
}
