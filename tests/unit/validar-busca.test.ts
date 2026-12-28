import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CICLOS_VENDIDOS, TIERS } from "@/lib/financeiro/billing/catalog";
import {
  buscaDoAtendimento,
  buscaDoBlog,
  buscaDoCheckout,
  buscaDoContato,
  buscaDoSuporte,
} from "@/lib/comum/buscas-das-rotas";
import { catalogSearchSchema, marketplaceSearchSchema } from "@/lib/marketplace/search-params";
import { diaDaBuscaOuVazio } from "@/lib/loja/tem-horario-pagina";
import { esquemaDeBusca } from "@/lib/comum/validar-busca";

/*
 * G6 item 9 (O4): os validateSearch saíram do zod. Cada esquema novo é
 * comparado com o zod que ele substituiu, entrada por entrada: as duas aceitam
 * e devolvem o mesmo objeto, ou as duas recusam. O novo nunca é mais permissivo.
 */

// Os esquemas zod de antes, copiados das rotas (a referência da equivalência).
const ZOD = {
  marketplace: z.object({
    q: z.string().catch("").default(""),
    uf: z.string().catch("").default(""),
    cidade: z.string().catch("").default(""),
  }),
  catalogo: z.object({
    q: z.string().catch("").default(""),
    uf: z.string().catch("").default(""),
    cidade: z.string().catch("").default(""),
    bairro: z.string().catch("").default(""),
    servico: z.string().catch("").default(""),
    disponibilidade: z.enum(["", "sim"]).catch("").default(""),
    // R57 F3: dia da busca; fora do formato ou da janela de hoje a hoje+30 vira ""
    data: z
      .string()
      .catch("")
      .default("")
      .transform((v) => diaDaBuscaOuVazio(v)),
  }),
  blog: z.object({ category: z.string().optional().catch("") }),
  checkout: z.object({
    plan: z.enum(TIERS).optional(),
    cycle: z.enum(CICLOS_VENDIDOS).optional(),
    shop_id: z.string().uuid().optional(),
  }),
  contato: z.object({
    assunto: z.string().max(200).optional(),
    // R086: slug da loja; fora do formato vira ausente (catch), nunca erro
    loja: z
      .string()
      .regex(/^[a-z0-9-]{1,160}$/)
      .optional()
      .catch(undefined),
  }),
  atendimento: z.object({
    conversation: z.string().uuid().optional(),
    aba: z.enum(["fila"]).optional(),
  }),
  suporte: z.object({
    usuario: z.string().uuid().optional().catch(undefined),
    loja: z.string().uuid().optional().catch(undefined),
  }),
};

// Os novos: os MESMOS objetos que as rotas usam (src/lib/comum/buscas-das-rotas.ts).
const NOVO = {
  marketplace: marketplaceSearchSchema,
  catalogo: catalogSearchSchema,
  blog: buscaDoBlog,
  checkout: buscaDoCheckout,
  contato: buscaDoContato,
  atendimento: buscaDoAtendimento,
  suporte: buscaDoSuporte,
};

const UUID_OK = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
// Valores hostis de verdade: tipo errado, array, número gigante, NaN, texto
// enorme, caracteres de controle, caminho com ../ e //, e o que vira redirect.
const HOSTIS: unknown[] = [
  undefined,
  null,
  "",
  " ",
  0,
  -1,
  1,
  1.5,
  "1.5",
  "3",
  "0",
  "-7",
  Number.NaN,
  "NaN",
  Infinity,
  -Infinity,
  Number.MAX_SAFE_INTEGER,
  2 ** 64,
  "1e309",
  "99999999999999999999999",
  true,
  false,
  [],
  ["a"],
  ["3"],
  {},
  { toString: () => "x" },
  "a".repeat(200),
  "a".repeat(201),
  "x".repeat(100_000),
  "\u0000",
  "linha\r\nLocation: https://mal.example",
  "‮",
  "../../etc/passwd",
  "..%2F..%2F",
  "//mal.example",
  "https://mal.example",
  "javascript:alert(1)",
  "<script>alert(1)</script>",
  "sim",
  "nao",
  "SIM",
  "starter",
  "pro",
  "premium",
  "enterprise",
  "Starter",
  "monthly",
  "yearly",
  "weekly",
  "fila",
  UUID_OK,
  UUID_OK.toUpperCase(),
  "00000000-0000-0000-0000-000000000000",
  "3f2b8c1e-4d5a-0b6c-8d7e-9f0a1b2c3d4e",
  "3f2b8c1e4d5a4b6c8d7e9f0a1b2c3d4e",
  `${UUID_OK}/../x`,
];

const CAMPOS: Record<keyof typeof ZOD, string[]> = {
  marketplace: ["q", "uf", "cidade"],
  catalogo: ["q", "uf", "cidade", "bairro", "servico", "disponibilidade", "data"],
  blog: ["category"],
  checkout: ["plan", "cycle", "shop_id"],
  contato: ["assunto", "loja"],
  atendimento: ["conversation", "aba"],
  suporte: ["usuario", "loja"],
};

type Saida = { ok: true; valor: unknown } | { ok: false };
const rodar = (parse: () => unknown): Saida => {
  try {
    return { ok: true, valor: parse() };
  } catch {
    return { ok: false };
  }
};

describe("validateSearch sem zod: equivalência com o zod substituído", () => {
  for (const nome of Object.keys(ZOD) as (keyof typeof ZOD)[]) {
    it(`${nome}: cada campo, com cada valor hostil, dá o mesmo resultado`, () => {
      const divergencias: string[] = [];
      const entradas: Record<string, unknown>[] = [{}, { extra: "ignorado" }];
      // campo enviado como undefined (navegação programática): a chave se mantém
      for (const campo of CAMPOS[nome]) entradas.push({ [campo]: undefined });
      for (const campo of CAMPOS[nome]) for (const v of HOSTIS) entradas.push({ [campo]: v });
      for (const entrada of entradas) {
        const zod = rodar(() => ZOD[nome].parse(entrada));
        const novo = rodar(() => NOVO[nome].parse(entrada));
        // chaves e valores de verdade (JSON.stringify esconderia chave com undefined)
        const igual =
          zod.ok === novo.ok &&
          (!zod.ok ||
            (novo.ok &&
              JSON.stringify(Object.keys(zod.valor as object).sort()) ===
                JSON.stringify(Object.keys(novo.valor as object).sort()) &&
              Object.keys(zod.valor as object).every((k) =>
                Object.is(
                  (zod.valor as Record<string, unknown>)[k],
                  (novo.valor as Record<string, unknown>)[k],
                ),
              )));
        if (!igual)
          divergencias.push(
            `${JSON.stringify(entrada)?.slice(0, 80)}: zod=${JSON.stringify(zod).slice(0, 80)} novo=${JSON.stringify(novo).slice(0, 80)}`,
          );
      }
      expect(divergencias).toEqual([]);
    });
  }

  it("o novo nunca aceita o que o zod recusa (checkout e contato, que viram redirect)", () => {
    for (const nome of ["checkout", "contato", "atendimento"] as const) {
      for (const campo of CAMPOS[nome])
        for (const v of HOSTIS) {
          const entrada = { [campo]: v };
          if (!rodar(() => ZOD[nome].parse(entrada)).ok) {
            expect(
              rodar(() => NOVO[nome].parse(entrada)).ok,
              `${nome}.${campo}=${String(v).slice(0, 40)}`,
            ).toBe(false);
          }
        }
    }
  });

  it("busca que não é objeto é recusada", () => {
    for (const entrada of [null, "q=x", 3, ["q"]]) {
      expect(NOVO.catalogo.safeParse(entrada).success).toBe(false);
      expect(NOVO.checkout["~standard"].validate(entrada)).toHaveProperty("issues");
    }
  });
});

describe("trava contra o zod voltar ao bundle principal", () => {
  const raiz = join(__dirname, "../../src");
  const arquivos = (pasta: string): string[] =>
    readdirSync(pasta).flatMap((nome) => {
      const caminho = join(pasta, nome);
      return statSync(caminho).isDirectory() ? arquivos(caminho) : [caminho];
    });

  it("nenhuma rota com validateSearch e nem o search-params.ts importam zod", () => {
    const rotas = arquivos(join(raiz, "routes")).filter((f) => /\.tsx?$/.test(f));
    const culpados = [
      ...rotas.filter((f) => /\bvalidateSearch\b/.test(readFileSync(f, "utf8"))),
      join(raiz, "lib/marketplace/search-params.ts"),
      join(raiz, "lib/comum/validar-busca.ts"),
      join(raiz, "lib/comum/buscas-das-rotas.ts"),
    ].filter((f) =>
      // from "zod", from "zod/v4", import "zod", import("zod"), require("zod")
      /(?:from\s+|import\s*\(?\s*|require\s*\(\s*)["']zod(?:\/[^"']*)?["']/.test(
        readFileSync(f, "utf8"),
      ),
    );
    expect(culpados.map((f) => f.slice(raiz.length))).toEqual([]);
  });
});

describe("tipos da busca (conferidos pelo tsc)", () => {
  it("o router recebe os tipos exatos", () => {
    const catalogo: {
      q: string;
      disponibilidade: "" | "sim";
    } = catalogSearchSchema.parse({});
    const checkout: {
      plan?: (typeof TIERS)[number];
      cycle?: (typeof CICLOS_VENDIDOS)[number];
      shop_id?: string;
    } = buscaDoCheckout.parse({});
    const contato: { assunto?: string } = buscaDoContato.parse({});
    // @ts-expect-error: plan fora da lista não é aceito pelo tipo de saída
    const errado: { plan?: "nenhum" } = buscaDoCheckout.parse({});
    expect([catalogo.q, checkout, contato, errado]).toHaveLength(4);
    expect(esquemaDeBusca(() => ({}))["~standard"].vendor).toBe("brizu");
  });
});
