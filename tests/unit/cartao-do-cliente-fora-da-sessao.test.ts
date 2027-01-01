/**
 * Os identificadores da Stripe da ficha (`stripe_customer_id`,
 * `default_payment_method_id`) e quem a arquivou (`archived_by`) não passam pela
 * sessão da pessoa: a tela de faltas pede só o que mostra, depois de conferir a
 * dona, e nenhuma leitura de `clients` fora da chave de serviço cita as colunas
 * (a 20261124003582 tira o SELECT delas: a leitura inteira falharia).
 */
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

const { listNoShowEvents } = await import("@/lib/financeiro/revenue-charges.functions");

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const PROIBIDAS = /stripe_customer_id|default_payment_method_id|archived_by/;
const estado = {
  dona: true as boolean,
  erroDaRegua: null as string | null,
  selects: [] as string[],
};

const supabase = {
  rpc: async (nome: string, args: unknown) => {
    expect([nome, args]).toEqual(["brizu_dona_da_loja", { _shop_id: LOJA, _user_id: "pessoa" }]);
    return {
      data: estado.erroDaRegua ? null : estado.dona,
      error: estado.erroDaRegua ? { message: estado.erroDaRegua } : null,
    };
  },
  from: (tabela: string) => {
    expect(tabela).toBe("barber_no_show_events");
    const q = {
      select: (colunas: string) => {
        estado.selects.push(colunas);
        return q;
      },
      eq: (coluna: string, valor: string) => {
        expect([coluna, valor]).toEqual(["shop_id", LOJA]);
        return q;
      },
      order: () => q,
      limit: async () => ({ data: [{ id: "f1", client: { name: "Ana" } }], error: null }),
    };
    return q;
  },
};
const listar = () =>
  (listNoShowEvents as unknown as (a: unknown) => Promise<unknown>)({
    data: { shopId: LOJA },
    context: { supabase, userId: "pessoa" },
  });

beforeEach(() => {
  estado.dona = true;
  estado.erroDaRegua = null;
  estado.selects = [];
});

describe("faltas da loja", () => {
  it("a dona recebe as faltas, sem identificador da Stripe nem telefone", async () => {
    expect(await listar()).toEqual([{ id: "f1", client: { name: "Ana" } }]);
    expect(estado.selects).toHaveLength(1);
    expect(estado.selects[0]).toContain("client:clients(name)");
    expect(estado.selects[0]).not.toMatch(/stripe_customer|payment_method|payment_intent|phone/);
  });

  it("quem não é dona é recusado antes de qualquer leitura, e erro ao conferir fecha", async () => {
    estado.dona = false;
    await expect(listar()).rejects.toThrow("forbidden");
    estado.erroDaRegua = "fora do ar";
    await expect(listar()).rejects.toThrow("owner check failed");
    expect(estado.selects).toEqual([]);
  });
});

/** As leituras de `clients` de um texto: quem lê e o que pede. */
function leituras(texto: string) {
  const diretas = [
    ...texto.matchAll(/([\w.]+)\s*\.from\(\s*["']clients["'][^)]*\)([^;]*?\.select\(([^)]*)\))?/g),
  ].map((m) => ({ quem: m[1]!, colunas: m[3] ?? "" }));
  const embutidas = [...texto.matchAll(/\bclients(?:![\w]+)*\(([^)]*)\)/g)].map((m) => ({
    quem: "embutida",
    colunas: m[1]!,
  }));
  return [...diretas, ...embutidas];
}
const ruim = (l: { quem: string; colunas: string }) =>
  !/admin$/i.test(l.quem) && (PROIBIDAS.test(l.colunas) || l.colunas.includes("*"));

describe("leituras de clients no app", () => {
  it("nenhuma leitura fora da chave de serviço pede as colunas fechadas nem a linha inteira", () => {
    const arquivos = readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((a) => `src/${a.replaceAll("\\", "/")}`)
      .filter((a) => /\.tsx?$/.test(a) && a !== "src/integrations/supabase/types.ts");
    const achadas = arquivos.flatMap((arquivo) =>
      leituras(readFileSync(arquivo, "utf8")).map((l) => ({ arquivo, ...l })),
    );
    // piso: a varredura enxerga as leituras que existem hoje
    expect(achadas.length).toBeGreaterThan(60);
    expect(achadas.filter(ruim)).toEqual([]);
  });

  it("contraprova: a leitura antiga das faltas e um asterisco seriam pegos", () => {
    const antiga = 'supabase.from("x").select("id, client:clients(name, stripe_customer_id)")';
    const inteira = 'supabase\n  .from("clients")\n  .select("*")';
    const servidor = 'admin.from("clients").select("stripe_customer_id")';
    expect(leituras(antiga).filter(ruim)).toHaveLength(1);
    expect(leituras(inteira).filter(ruim)).toHaveLength(1);
    expect(leituras(servidor).filter(ruim)).toEqual([]);
  });
});
