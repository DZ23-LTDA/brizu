import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): as regras de dono e de
 * membro são RPCs com handler próprio e a loja é lida da tabela `shops` pelos
 * filtros reais — outra loja na mesma tabela prova que a instância vem da loja
 * pedida, nunca de outra.
 */
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

import { resolveEvolutionShopAccess } from "@/lib/atendimento/evolution.functions";

const DONOS: Record<string, string[]> = { "owner-1": ["shop-1"], "owner-2": ["shop-2"] };
const MEMBROS: Record<string, string[]> = { "member-1": ["shop-1"], "manager-1": ["shop-1"] };
// gestão da loja (dono, admin, gerente): quem lê o status da conexão
const GESTAO: Record<string, string[]> = { "manager-1": ["shop-1"] };
const papel = (mapa: Record<string, string[]>) => (a: unknown) => {
  const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
  return (mapa[_user_id] ?? []).includes(_shop_id);
};

function montar(
  instancia: string | null,
  extra: Pick<OpcoesSupabaseMock, "erros" | "rpc"> = {},
): void {
  estado.sb = makeSupabaseMock(
    {
      shops: [
        { id: "shop-1", whatsapp_instance_name: instancia },
        { id: "shop-2", whatsapp_instance_name: "orphan-instance" },
      ],
    },
    {
      gravar: true,
      erros: extra.erros,
      rpc: {
        is_shop_primary_owner: papel(DONOS),
        is_shop_member: (a) => papel(MEMBROS)(a) || papel(DONOS)(a),
        is_shop_manager: (a) => papel(GESTAO)(a) || papel(DONOS)(a),
        ...extra.rpc,
      },
    },
  );
}

describe("Evolution provider binding authorization", () => {
  beforeEach(() => montar(null));

  it("permite o fluxo create sem vínculo e não inventa nome vindo do cliente", async () => {
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true)).resolves.toEqual({
      ok: true,
      shopId: "shop-1",
      instanceName: null,
    });
    expect(estado.sb!.chamadasRpc).toEqual([
      { nome: "is_shop_primary_owner", args: { _shop_id: "shop-1", _user_id: "owner-1" } },
    ]);
  });

  it("bloqueia logout/history/status mutável quando a loja não tem vínculo", async () => {
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "no_instance",
    });
  });

  it("nome só com espaços conta como sem vínculo", async () => {
    montar("   ");
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "no_instance",
    });
  });

  it("resolve exclusivamente a instância persistida da loja pedida (nunca a de outra loja)", async () => {
    montar("tenant-bound-instance");

    const result = await resolveEvolutionShopAccess("owner-1", "shop-1", true, true);

    expect(result).toEqual({
      ok: true,
      shopId: "shop-1",
      instanceName: "tenant-bound-instance",
    });
    expect(JSON.stringify(result)).not.toContain("orphan-instance");
    // a leitura da loja filtra pelo id pedido e só depois da permissão
    expect(estado.sb!.chamadas).toEqual([
      expect.objectContaining({
        tabela: "shops",
        operacao: "select",
        filtros: expect.arrayContaining([["eq", "id", "shop-1"]]),
      }),
    ]);
  });

  it("dono de OUTRA loja é recusado e nem chega a ler a loja", async () => {
    await expect(resolveEvolutionShopAccess("owner-2", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(estado.sb!.chamadas).toEqual([]);
  });

  it("gerente lê (requireOwner=false) mas não age como dono (requireOwner=true)", async () => {
    montar("tenant-bound-instance");
    await expect(resolveEvolutionShopAccess("manager-1", "shop-1", false)).resolves.toMatchObject({
      ok: true,
      instanceName: "tenant-bound-instance",
    });
    await expect(resolveEvolutionShopAccess("manager-1", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual([
      "is_shop_manager",
      "is_shop_primary_owner",
    ]);
  });

  it("membro fora da gestão (recepção, profissional) não lê o status", async () => {
    montar("tenant-bound-instance");
    await expect(resolveEvolutionShopAccess("member-1", "shop-1", false)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });
  });

  it("falha fechado quando RBAC ou lookup da loja falham", async () => {
    await expect(resolveEvolutionShopAccess("attacker", "shop-1", false, true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });

    montar("tenant-bound-instance", {
      rpc: { is_shop_primary_owner: () => ({ data: null, error: { message: "rpc down" } }) },
    });
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });

    montar("tenant-bound-instance", { erros: { "shops.select": { message: "db unavailable" } } });
    await expect(resolveEvolutionShopAccess("owner-1", "shop-1", true, true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });
  });

  it("loja inexistente: recusa mesmo com permissão (RPC devolve true)", async () => {
    estado.sb = makeSupabaseMock(
      { shops: [] },
      { gravar: true, rpc: { is_shop_primary_owner: () => true } },
    );
    await expect(resolveEvolutionShopAccess("owner-1", "shop-x", true)).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });
  });
});
