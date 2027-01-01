/**
 * Banco de mentira da fila de conversas: aplica de verdade os filtros que a tela
 * usa (loja, status, responsável, updated_at, busca, cursor, ordem e teto), para
 * as corridas entre "Carregar mais" e a atualização serem exercitadas.
 */
export type ConversaFalsa = Record<string, unknown> & {
  id: string;
  shop_id: string;
  status: string;
  assigned_to: string | null;
  last_message_at: string | null;
  updated_at: string;
  phone: string;
  contact_name: string | null;
};

export type Leitura = { colunas: string; desde: string | null; limite: number; cursor: boolean };

export function bancoDeConversas() {
  const banco = {
    linhas: [] as ConversaFalsa[],
    leituras: [] as Leitura[],
    falhar: false as boolean | ((l: Leitura) => boolean),
    /** a leitura que casar fica sem responder até `soltar()` */
    segurar: null as null | ((l: Leitura) => boolean),
    presas: [] as Array<() => void>,
    soltar: () => banco.presas.splice(0).forEach((s) => s()),
    consulta,
  };
  function consulta() {
    const filtros: Array<(c: ConversaFalsa) => boolean> = [];
    let cursor: string | null = null;
    let desde: string | null = null;
    let porUpdated = false;
    let contagem = false;
    const valor = (c: ConversaFalsa, coluna: string) => c[coluna];
    const ordenar = (linhas: ConversaFalsa[]) =>
      [...linhas].sort((a, b) =>
        porUpdated
          ? Date.parse(a.updated_at) - Date.parse(b.updated_at)
          : Date.parse(b.last_message_at ?? "1970-01-01") -
              Date.parse(a.last_message_at ?? "1970-01-01") || (a.id < b.id ? 1 : -1),
      );
    const resolver = () => ordenar(banco.linhas.filter((c) => filtros.every((f) => f(c))));
    const q = {
      select: (_colunas: string, opcoes?: { head?: boolean }) => {
        contagem = !!opcoes?.head;
        return q;
      },
      eq: (coluna: string, v: unknown) => {
        filtros.push((c) => valor(c, coluna) === v);
        return q;
      },
      is: (coluna: string, v: unknown) => {
        filtros.push((c) => valor(c, coluna) === v);
        return q;
      },
      in: (coluna: string, vs: unknown[]) => {
        filtros.push((c) => vs.includes(valor(c, coluna)));
        return q;
      },
      gte: (coluna: string, v: string) => {
        desde = v;
        filtros.push((c) => Date.parse(String(valor(c, coluna))) >= Date.parse(v));
        return q;
      },
      filter: (coluna: string, operador: string, v: string) => {
        filtros.push((c) =>
          operador === "like"
            ? String(valor(c, coluna)).includes(v.slice(1, -1))
            : new RegExp(v, "i").test(String(valor(c, coluna) ?? "")),
        );
        return q;
      },
      or: (f: string) => {
        cursor = /id\.lt\.([^,)]+)/.exec(f)![1]!;
        return q;
      },
      order: (coluna: string) => {
        if (coluna === "updated_at") porUpdated = true;
        return q;
      },
      maybeSingle: async () => ({ data: resolver()[0] ?? null, error: null }),
      limit: async (limite: number) => {
        const leitura = { colunas: "*", desde, limite, cursor: !!cursor };
        banco.leituras.push(leitura);
        const falhou =
          typeof banco.falhar === "function" ? banco.falhar(leitura) : Boolean(banco.falhar);
        if (falhou) return { data: null, error: { message: "caiu" } };
        let linhas = resolver();
        if (cursor) {
          const todas = ordenar(banco.linhas);
          const i = todas.findIndex((c) => c.id === cursor);
          const depois = new Set(todas.slice(i + 1).map((c) => c.id));
          linhas = linhas.filter((c) => depois.has(c.id));
        }
        const resposta = { data: linhas.slice(0, limite).map((c) => ({ ...c })), error: null };
        if (banco.segurar?.(leitura)) await new Promise<void>((ok) => banco.presas.push(ok));
        return resposta;
      },
      // a contagem (head) é aguardada sem limit
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
        Promise.resolve(
          banco.falhar === true
            ? { count: null, data: null, error: { message: "caiu" } }
            : { count: contagem ? resolver().length : null, data: null, error: null },
        ).then(ok, falha),
    };
    return q;
  }
  return banco;
}
