import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * R64 V13: o importador do catálogo lia pela sessão, que só enxerga o que é da própria pessoa: a
 * duplicada de outra conta passava por nova, e desfazer dizia "desfeita" com zero removidas. A sessão
 * aqui não enxerga nada; o servidor enxerga tudo.
 */
const estado = vi.hoisted(() => ({ admin: null as unknown }));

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
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async (c: { papel: string }) => {
    if (c.papel !== "super_admin") throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

const imp = await import("@/lib/loja/marketplace-import.functions");

type Linha = Record<string, unknown>;
const IMPORTACAO = "55555555-5555-4555-8555-555555555555";
const URL_DELA = "https://exemplo.invalid/salao";
const VAZIO = { shops: [], marketplace_imports: [], business_hours: [], services: [] };

const chamar = (fn: unknown, data: Linha = {}, papel = "super_admin") =>
  (fn as (a: unknown) => Promise<Linha>)({
    data,
    context: {
      userId: "admin-1",
      supabase: makeSupabaseMock(VAZIO, {
        gravar: true,
        rpc: { seed_default_business_hours: () => null },
      }),
      papel,
    },
  });
function banco(shops: Linha[], opcoes: OpcoesSupabaseMock = {}) {
  estado.admin = makeSupabaseMock(
    {
      ...VAZIO,
      shops,
      marketplace_imports: [{ id: IMPORTACAO, status: "completed", created_at: "2026-01-01" }],
    },
    {
      gravar: true,
      rpc: { seed_default_business_hours: () => null },
      padroes: { marketplace_imports: { id: "importacao-nova" } },
      ...opcoes,
    },
  );
}
const ler = async (tabela: string) =>
  (await (estado.admin as SupabaseClient).from(tabela).select("*")).data as Linha[];

const deOutraConta = {
  id: "loja-1",
  owner_id: "outra-pessoa",
  name: "Salão Prova",
  city: "Recife",
  state: "PE",
  source_url: URL_DELA,
  cnpj: null,
  claim_status: "claimed",
  import_id: null,
};
const arquivo = {
  rows: [{ nome: "Salão Prova", cidade: "Recife", uf: "PE", link: URL_DELA }],
  mapping: { nome: "name", cidade: "city", uf: "state", link: "source_url" },
};
const importar = (extra: Linha = {}) =>
  chamar(imp.runMarketplaceImport, {
    ...arquivo,
    filename: "prova.csv",
    geocode: false,
    ramos: ["salao"],
    ...extra,
  });
const importada = (id: string, claim_status: string) => ({
  ...deOutraConta,
  id,
  claim_status,
  import_id: IMPORTACAO,
});
const desfazer = (papel?: string) =>
  chamar(imp.rollbackMarketplaceImport, { import_id: IMPORTACAO }, papel);
const situacao = async () => (await ler("marketplace_imports"))[0].status;

beforeEach(() => banco([{ ...deOutraConta }]));

describe("duplicadas", () => {
  it("ATAQUE: a prévia reconhece o estabelecimento de outra conta", async () => {
    await expect(chamar(imp.previewMarketplaceImport, arquivo)).resolves.toMatchObject({
      duplicates: 1,
      valid: 0,
    });
  });

  it("ATAQUE: importar não cria de novo nem mexe no que já tem dono", async () => {
    await expect(importar()).resolves.toMatchObject({ created: 0, ignored: 1 });
    expect(await ler("shops")).toEqual([deOutraConta]);
  });

  it("ATAQUE: nome com curinga (% _) não casa nem sobrescreve outro estabelecimento", async () => {
    // um estabelecimento ainda sem dono, que poderia ser sobrescrito se a busca casasse errado
    const semDono = {
      ...deOutraConta,
      id: "loja-aberta",
      owner_id: null,
      claim_status: "imported",
      import_id: null,
    };
    banco([semDono]);
    // o arquivo traz nomes com os curingas do PostgREST; com .ilike eles casariam "Salão Prova"
    const ataque = {
      rows: [
        { nome: "Salão %", cidade: "Recife", uf: "PE", link: "https://x.example/a" },
        { nome: "Sal_o Prova", cidade: "Recife", uf: "PE", link: "https://x.example/b" },
        { nome: "Sal*o Prova", cidade: "Recife", uf: "PE", link: "https://x.example/c" },
      ],
      mapping: { nome: "name", cidade: "city", uf: "state", link: "source_url" },
    };
    const r = (await importar({ ...ataque })) as { created: number; ignored: number };
    // os três são nomes NOVOS (% _ * são literais, não curinga): nenhum sobrescreve o existente
    expect(r.created).toBe(3);
    const lojas = await ler("shops");
    const prova = lojas.find((l) => l.id === "loja-aberta");
    expect(prova).toEqual(semDono); // intacto: contato, link e situação não mudaram
    expect(lojas.map((l) => l.name).sort()).toEqual([
      "Sal*o Prova",
      "Sal_o Prova",
      "Salão %",
      "Salão Prova",
    ]);
  });

  it("busca de duplicada que falhou não vira estabelecimento novo", async () => {
    banco([{ ...deOutraConta }], { erros: { "shops.select": { message: "caiu" } } });
    await expect(chamar(imp.previewMarketplaceImport, arquivo)).rejects.toThrow(
      "Não foi possível conferir as duplicadas",
    );
    await expect(importar()).resolves.toMatchObject({ created: 0, errors: 1 });
  });

  it.each([
    ["11.222.333/0001-81", "11.222.333/0001-81"],
    ["11.222.333/0001-82", null],
  ])("CNPJ %s na planilha: grava %s, e a linha entra", async (veio, fica) => {
    banco([]);
    await expect(
      chamar(imp.runMarketplaceImport, {
        rows: [{ ...arquivo.rows[0], doc: veio }],
        mapping: { ...arquivo.mapping, doc: "cnpj" },
        ramos: ["salao"],
        filename: "prova.csv",
        geocode: false,
      }),
    ).resolves.toMatchObject({ created: 1, errors: 0 });
    expect(await ler("shops")).toEqual([expect.objectContaining({ cnpj: fica })]);
    const historico = JSON.stringify(await ler("marketplace_imports"));
    expect(historico.includes("entrou sem CNPJ")).toBe(fica === null);
  });

  it("novo de verdade é criado pelo servidor e entra no histórico", async () => {
    banco([]);
    await expect(importar()).resolves.toMatchObject({ created: 1, errors: 0 });
    expect(await ler("shops")).toEqual([
      expect.objectContaining({ ramos: ["salao"], ramos_a_confirmar: true }),
    ]);
    const { imports } = (await chamar(imp.listMarketplaceImports)) as { imports: Linha[] };
    expect(imports).toContainEqual(
      expect.objectContaining({ filename: "prova.csv", status: "completed", success_rows: 1 }),
    );
  });
});

describe("o ramo de quem é importado", () => {
  const misturado = {
    rows: [
      { nome: "Estúdio Prova", cidade: "Recife", uf: "PE", tipo: "Tattoo e Piercing; salao" },
      { nome: "Sem Ramo", cidade: "Recife", uf: "PE", tipo: "" },
      { nome: "Padaria", cidade: "Recife", uf: "PE", tipo: "padaria" },
    ],
    mapping: { nome: "name", cidade: "city", uf: "state", tipo: "ramos" },
  };

  it.each([
    ["sem escolher o ramo do lote", undefined],
    ["com a lista vazia", []],
    ["com um ramo que não existe", ["padaria"]],
  ])("ATAQUE: importar %s não grava nada", async (_, ramos) => {
    banco([]);
    await expect(importar({ ramos })).rejects.toThrow();
    expect(await ler("shops")).toEqual([]);
  });

  it("ATAQUE: arquivo com ramos misturados vale por linha; linha sem ramo ou desconhecido é recusada, nunca chutada", async () => {
    banco([]);
    await expect(chamar(imp.previewMarketplaceImport, misturado)).resolves.toMatchObject({
      valid: 1,
      invalid: 2,
    });
    // mesmo que venha um ramo do lote junto, ele não cobre a linha sem ramo
    await expect(importar({ ...misturado, ramos: ["barbearia"] })).resolves.toMatchObject({
      created: 1,
      errors: 2,
    });
    expect(await ler("shops")).toEqual([
      expect.objectContaining({ name: "Estúdio Prova", ramos: ["tattoo", "salao"] }),
    ]);
  });

  it("quem já está no Brizu mantém o ramo que tem, e linha sem ramo é recusada também para ele", async () => {
    const jaExiste = { ...importada("a", "imported"), ramos: ["barbearia"], phone: null };
    const linha = (tipo: string) => ({
      rows: [{ ...arquivo.rows[0], fone: "+5581900000000", tipo }],
      mapping: { ...arquivo.mapping, fone: "phone", tipo: "ramos" },
      ramos: undefined,
    });
    banco([jaExiste]);
    // a prévia conta como a importação: recusada, e não duplicada
    await expect(chamar(imp.previewMarketplaceImport, linha("padaria"))).resolves.toMatchObject({
      invalid: 1,
      duplicates: 0,
    });
    await expect(importar(linha("padaria"))).resolves.toMatchObject({ updated: 0, errors: 1 });
    expect(await ler("shops")).toEqual([jaExiste]);
    await expect(importar(linha("tattoo"))).resolves.toMatchObject({ updated: 1, errors: 0 });
    expect(await ler("shops")).toEqual([
      expect.objectContaining({ ramos: ["barbearia"], phone: "+5581900000000" }),
    ]);
  });
});

describe("desfazer", () => {
  it("remove só o que ninguém recebeu e marca o histórico", async () => {
    banco([importada("a", "imported"), importada("b", "invited"), importada("c", "claimed")]);
    await expect(desfazer()).resolves.toEqual({ removed: 1, marcada: true });
    expect((await ler("shops")).map((s) => s.id)).toEqual(["b", "c"]);
    expect(await situacao()).toBe("rolled_back");
  });

  it("ATAQUE: zero removidas não vira 'desfeita'", async () => {
    banco([importada("c", "claimed")]);
    await expect(desfazer()).rejects.toThrow("Nada foi removido");
    expect(await situacao()).toBe("completed");
  });

  it("removeu, mas o histórico não gravou: diz isso", async () => {
    banco([importada("a", "imported")], {
      erros: { "marketplace_imports.update": { message: "caiu" } },
    });
    await expect(desfazer()).resolves.toEqual({ removed: 1, marcada: false });
    expect(await situacao()).toBe("completed");

    // desfazer de novo acerta o histórico: não resta nenhum estabelecimento da importação
    banco(await ler("shops"));
    await expect(desfazer()).resolves.toEqual({ removed: 0, marcada: true });
    expect(await situacao()).toBe("rolled_back");
  });

  it("quem não é super_admin não remove nada", async () => {
    banco([importada("a", "imported")]);
    await expect(desfazer("owner")).rejects.toThrow("Forbidden");
    expect(await ler("shops")).toHaveLength(1);
  });
});
