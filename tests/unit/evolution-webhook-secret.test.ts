import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): a loja vem da tabela
 * `shops` pelos filtros reais e o get-or-create do segredo é um RPC com
 * handler que guarda o valor (como a linha do banco).
 */
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  segredos: {} as Record<string, string>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

import { ensureShopWebhookSecret } from "@/lib/evolution.functions";

type Loja = { id: string; whatsapp_instance_name: string | null };

function montar(
  lojas: Loja[],
  extra: Pick<OpcoesSupabaseMock, "erros"> & { rpc?: (a: unknown) => unknown } = {},
): void {
  estado.sb = makeSupabaseMock(
    { shops: lojas },
    {
      gravar: true,
      erros: extra.erros,
      rpc: {
        get_or_create_evolution_webhook_secret:
          extra.rpc ??
          ((a) => {
            const { _shop_id } = a as { _shop_id: string };
            estado.segredos[_shop_id] ??= `segredo-persistido-${_shop_id}`;
            return estado.segredos[_shop_id];
          }),
      },
    },
  );
}

const LOJA_1: Loja = { id: "shop-1", whatsapp_instance_name: null };

describe("Evolution webhook secret", () => {
  beforeEach(() => {
    estado.segredos = {};
    montar([LOJA_1, { id: "shop-2", whatsapp_instance_name: "dz23_shop2" }]);
  });

  it("falha fechado quando a loja não existe", async () => {
    montar([{ id: "shop-2", whatsapp_instance_name: "dz23_shop2" }]);

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_shop_not_found",
    );
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it("falha fechado quando o lookup da loja falha", async () => {
    montar([LOJA_1], { erros: { "shops.select": { message: "db unavailable" } } });

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_shop_lookup_failed",
    );
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it("não devolve secret efêmero quando o RPC atômico falha", async () => {
    montar([LOJA_1], { rpc: () => ({ data: null, error: { message: "write rejected" } }) });

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_secret_persist_failed",
    );
    expect(estado.sb!.chamadasRpc).toEqual([
      { nome: "get_or_create_evolution_webhook_secret", args: { _shop_id: "shop-1" } },
    ]);
  });

  it("loja apagada entre a leitura e o RPC (P0002) vira loja não encontrada", async () => {
    montar([LOJA_1], {
      rpc: () => ({ data: null, error: { message: "no shop", code: "P0002" } }),
    });

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_shop_not_found",
    );
  });

  it("falha fechado quando o RPC não devolve um segredo válido", async () => {
    montar([LOJA_1], { rpc: () => "short" });

    await expect(ensureShopWebhookSecret("dz23_shop1", "shop-1")).rejects.toThrow(
      "evolution_webhook_secret_persist_failed",
    );
  });

  it("chamadores repetidos recebem o mesmo segredo persistido que irá no header", async () => {
    // A concorrência real (duas sessões bloqueadas na mesma linha da loja) é
    // exercitada pelo contrato PG17; aqui verificamos o contrato do chamador.
    const first = await ensureShopWebhookSecret("dz23_shop1", "shop-1");
    const second = await ensureShopWebhookSecret("dz23_shop1", "shop-1");

    expect(first).toBe("segredo-persistido-shop-1");
    expect(second).toBe(first);
    expect(estado.sb!.chamadasRpc).toHaveLength(2);
  });

  it("sem shopId, resolve a loja pela instância e usa o id DELA no RPC", async () => {
    await expect(ensureShopWebhookSecret("dz23_shop2")).resolves.toBe(
      "segredo-persistido-shop-2",
    );
    expect(estado.sb!.chamadas[0]?.filtros).toContainEqual([
      "eq",
      "whatsapp_instance_name",
      "dz23_shop2",
    ]);
    expect(estado.sb!.chamadasRpc).toEqual([
      { nome: "get_or_create_evolution_webhook_secret", args: { _shop_id: "shop-2" } },
    ]);
  });

  it("instância que nenhuma loja tem: loja não encontrada, sem RPC", async () => {
    await expect(ensureShopWebhookSecret("instancia-desconhecida")).rejects.toThrow(
      "evolution_webhook_shop_not_found",
    );
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it("rejeita vínculo persistido com outra instância", async () => {
    montar([{ id: "shop-1", whatsapp_instance_name: "bound-instance" }]);

    await expect(ensureShopWebhookSecret("orphan-instance", "shop-1")).rejects.toThrow(
      "evolution_webhook_instance_mismatch",
    );
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it("a mesma instância já vinculada é aceita", async () => {
    montar([{ id: "shop-1", whatsapp_instance_name: "bound-instance" }]);
    await expect(ensureShopWebhookSecret("bound-instance", "shop-1")).resolves.toBe(
      "segredo-persistido-shop-1",
    );
  });
});
