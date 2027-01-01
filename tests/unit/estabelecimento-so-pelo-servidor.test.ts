/**
 * R64 (migração 20261124003330): a API não cria nem apaga estabelecimento, nem com a sessão do
 * administrador da plataforma. A importação do marketplace e o desfazer dela gravam com a chave de
 * serviço, depois da guarda do super_admin com segundo fator. A recusa do banco é provada em
 * tests/sql/estabelecimento-so-pelo-servidor.sql.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Banco = ReturnType<typeof makeSupabaseMock>;
type Leitura = { select(colunas: string): Promise<{ data: Array<{ id: string }> }> };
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
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

import {
  rollbackMarketplaceImport,
  runMarketplaceImport,
} from "@/lib/loja/marketplace-import.functions";

const IMPORTACAO = "11111111-1111-4111-8111-111111111111";
const RECUSA = { message: "permission denied for table shops", code: "42501" };

// a sessão como o banco passa a responder: lê e atualiza, mas não insere nem apaga
const sessaoDaApi = (superAdmin = true) =>
  makeSupabaseMock(
    {
      shops: [],
      services: [],
      business_hours: [],
      shop_photos: [],
      marketplace_imports: [{ id: IMPORTACAO, status: "completed" }],
    },
    {
      gravar: true,
      erros: { "shops.insert": RECUSA, "shops.delete": RECUSA },
      rpc: { has_role: () => superAdmin, seed_default_business_hours: () => null },
    },
  );
const chamar = (fn: unknown, sessao: Banco, data: unknown, aal = "aal2") =>
  (fn as (a: unknown) => Promise<Record<string, unknown>>)({
    data,
    context: { supabase: sessao, userId: "admin-1", claims: { aal } },
  });
const emShops = (sb: Banco, operacao: string) =>
  sb.chamadas.filter((c) => c.tabela === "shops" && c.operacao === operacao);

let admin: Banco;
beforeEach(() => {
  admin = makeSupabaseMock(
    {
      shops: [
        { id: "importado", import_id: IMPORTACAO, claim_status: "imported" },
        { id: "reivindicado", import_id: IMPORTACAO, claim_status: "claimed" },
        { id: "de-outra", import_id: "outra", claim_status: "imported" },
      ],
      marketplace_imports: [{ id: IMPORTACAO, status: "completed" }],
    },
    { gravar: true, rpc: { has_role: () => true } },
  );
  estado.admin = admin;
});

describe("importação do marketplace", () => {
  const arquivo = {
    rows: [{ Nome: "Studio Prova", Cidade: "Campinas" }],
    mapping: { Nome: "name", Cidade: "city" },
    filename: "prova.csv",
    ramos: ["tattoo"],
  };

  it("cria com a chave de serviço, no plano grátis, e nunca pela sessão", async () => {
    const sessao = sessaoDaApi();
    const r = await chamar(runMarketplaceImport, sessao, arquivo);
    expect(r).toMatchObject({ created: 1, errors: 0 });
    expect(emShops(sessao, "insert")).toEqual([]);
    expect(emShops(admin, "insert")).toHaveLength(1);
    expect(emShops(admin, "insert")[0]!.dados).toMatchObject({
      owner_id: "admin-1",
      name: "Studio Prova",
      ramos: ["tattoo"],
      plan: "free",
      claim_status: "imported",
    });
  });

  it("desfazer apaga com a chave de serviço, e só o que ninguém reivindicou", async () => {
    const sessao = sessaoDaApi();
    await expect(
      chamar(rollbackMarketplaceImport, sessao, { import_id: IMPORTACAO }),
    ).resolves.toEqual({ removed: 1, marcada: true });
    expect(emShops(sessao, "delete")).toEqual([]);
    const { data } = await (admin.from("shops") as unknown as Leitura).select("id");
    expect(data.map((l) => l.id).sort()).toEqual(["de-outra", "reivindicado"]);
  });

  it("sem o papel ou sem o segundo fator, a chave de serviço não grava nada", async () => {
    for (const [sessao, aal] of [
      [sessaoDaApi(false), "aal2"],
      [sessaoDaApi(), "aal1"],
    ] as const) {
      await expect(chamar(runMarketplaceImport, sessao, arquivo, aal)).rejects.toThrow();
      await expect(
        chamar(rollbackMarketplaceImport, sessao, { import_id: IMPORTACAO }, aal),
      ).rejects.toThrow();
    }
    expect(emShops(admin, "insert")).toEqual([]);
    expect(emShops(admin, "delete")).toEqual([]);
  });
});

it("nenhum código do app insere ou apaga em shops com a sessão da pessoa", () => {
  const arquivos = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) =>
    /\.tsx?$/.test(f),
  );
  const gravacoes = arquivos.flatMap((f) =>
    [
      ...readFileSync(join("src", f), "utf8").matchAll(
        /([\w.()]+)\s*\.from\(\s*["'`]shops["'`][^)]*\)\s*\.(insert|upsert|delete)\(/g,
      ),
    ].map((m) => ({ arquivo: f.replaceAll("\\", "/"), cliente: m[1], operacao: m[2] })),
  );
  expect(gravacoes.length).toBeGreaterThanOrEqual(3);
  expect(gravacoes.filter((g) => g.cliente !== "supabaseAdmin")).toEqual([]);
});
