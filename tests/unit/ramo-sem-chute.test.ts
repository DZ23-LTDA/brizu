import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { tiposDaEmpresa } from "@/lib/conteudo/seo-loja";
import { capaPadraoDaEmpresa, nomesDosRamos, RAMO_IDS, RAMOS } from "@/lib/loja/ramos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  ERRO_PAGINA_ANTIGA,
  lerComRamos,
  ramosDoTexto,
  RamosEscolhidos,
} from "@/lib/loja/ramos-escolhidos";
import { MIGRACOES, migracao } from "../support/schema-brizu";

/*
 * Item 1.191 (20261124003451): shops.ramos perdeu o valor padrão {barbearia}. Quem criar estabelecimento sem dizer o
 * ramo falha no banco; aqui a falha aparece antes, em migração e em código. O comportamento no banco está em
 * tests/sql/brizu-ramos-assertions.sql, convite-de-posse.sql, catalogo-comportamento.sql e plataforma-cria-loja-atomica.sql.
 */
const CORTE = "20261124003451_brizu_ramo_sem_chute.sql";

/** INSERT em public.shops cuja lista de colunas não tem ramos. */
const insercoesSemRamo = (sql: string) =>
  [
    ...sql
      .replace(/--[^\n]*/g, "")
      .matchAll(/insert\s+into\s+(?:public\.)?shops\b(?!')(?:\s+as\s+\w+)?\s*(\([^)]*\))?/gi),
  ].filter((m) => !/\bramos\b/.test(m[1] ?? ""));

/** .from("shops").insert/upsert de um objeto sem ramos. */
const gravacoesSemRamo = (codigo: string) =>
  [
    ...codigo.matchAll(
      /\.from\(\s*["'`]shops["'`]\s*\)\s*\.(?:insert|upsert)\(([\s\S]*?)\)\s*(?:\.|;)/g,
    ),
  ].filter((m) => !/\bramos\b/.test(m[1]!));

describe("página aberta antes da mudança", () => {
  it("sem o campo do ramo, diz para atualizar, e a tela mostra essa frase; lista vazia continua recusada", () => {
    const esquema = z.object({ token: z.string(), ramos: RamosEscolhidos });
    const recusa = (dados: unknown) => {
      try {
        return lerComRamos(esquema, dados);
      } catch (e) {
        return mensagemDeErroParaTela(e, "genérica");
      }
    };
    expect(recusa({ token: "t" })).toBe(ERRO_PAGINA_ANTIGA);
    expect(recusa({ token: "t", ramos: ["tattoo"] })).toEqual({ token: "t", ramos: ["tattoo"] });
    expect(() => lerComRamos(esquema, { token: "t", ramos: [] })).toThrow();
    // os três caminhos que uma página antiga ainda chama
    for (const f of [
      "src/lib/loja/shop-claim.functions.ts",
      "src/lib/plataforma/pre-registration.server.ts",
      "src/lib/plataforma/platform-ops.functions.ts",
    ])
      expect(readFileSync(join(process.cwd(), f), "utf8"), f).toMatch(/lerComRamos\(/);
  });
});

describe("nenhum estabelecimento nasce sem dizer o ramo", () => {
  it("migração a partir da 3451 não insere sem ramos nem devolve o valor padrão", () => {
    const novas = MIGRACOES.filter((m) => m >= CORTE);
    expect(novas[0]).toBe(CORTE);
    for (const m of novas) {
      expect(insercoesSemRamo(migracao(m)), m).toEqual([]);
      expect(migracao(m), m).not.toMatch(/alter\s+(?:column\s+)?ramos\s+set\s+default/i);
    }
    expect(migracao(CORTE)).toContain("ALTER TABLE public.shops ALTER COLUMN ramos DROP DEFAULT;");
  });

  it("nenhum arquivo do app grava estabelecimento sem ramos", () => {
    const arquivos = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) =>
      /\.tsx?$/.test(f),
    );
    const achados = arquivos.filter(
      (f) => gravacoesSemRamo(readFileSync(join("src", f), "utf8")).length > 0,
    );
    expect(achados).toEqual([]);
  }, 30_000);

  it("o banco reconhece os mesmos ramos do app, e só eles", () => {
    const corpo = migracao(CORTE)
      .split("FUNCTION private.brizu_ramos_escolhidos(")[1]!
      .split("$$;")[0]!;
    const lista = corpo.split("ANY (ARRAY[")[1]!.split("]")[0]!;
    expect([...lista.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort()).toEqual([...RAMO_IDS].sort());
  });

  it("a própria trava reprova o que deve reprovar", () => {
    expect(
      insercoesSemRamo("INSERT INTO public.shops (owner_id, name) VALUES (1, 'x');"),
    ).toHaveLength(1);
    expect(insercoesSemRamo("insert into shops select * from x;")).toHaveLength(1);
    expect(insercoesSemRamo("INSERT INTO public.shops(name,ramos) VALUES ('x', r);")).toEqual([]);
    expect(insercoesSemRamo("INSERT INTO public.shop_members (shop_id) VALUES (1);")).toEqual([]);
    // trecho de troca por texto numa migração, fechado em aspas: não é uma inserção
    expect(insercoesSemRamo("SELECT pg_temp.trocar(f, 'INSERT INTO public.shops', 'x');")).toEqual(
      [],
    );
    expect(gravacoesSemRamo('db.from("shops").insert({ name }).select("id");')).toHaveLength(1);
    expect(gravacoesSemRamo('db.from("shops").insert({ name, ramos }).select("id");')).toEqual([]);
  });
});

describe("ramo escrito na planilha", () => {
  it("aceita o id e o nome de cada um dos ramos, sem ligar para acento e maiúscula", () => {
    for (const r of RAMOS) {
      expect(ramosDoTexto(r.id), r.id).toEqual([r.id]);
      expect(ramosDoTexto(` ${r.nome.toUpperCase()} `), r.nome).toEqual([r.id]);
    }
  });

  it("vários ramos ficam na ordem, sem repetir", () => {
    expect(ramosDoTexto("tattoo; Salão, tattoo|nails")).toEqual(["tattoo", "salao", "nails"]);
  });

  it.each([[""], ["  "], [";"], [null], [undefined], ["padaria"], ["salao;padaria"]])(
    "%j não vira ramo nenhum",
    (texto) => expect(ramosDoTexto(texto)).toBeNull(),
  );
});

it("pré-cadastro sem ramo na busca: nada no cartão e na página, capa geral, e o Google lê só LocalBusiness", () => {
  expect(nomesDosRamos([])).toBe("");
  expect(capaPadraoDaEmpresa([])).toBe("/marketing/brizu/hero-900.webp");
  expect(tiposDaEmpresa([])).toBe("LocalBusiness");
});
