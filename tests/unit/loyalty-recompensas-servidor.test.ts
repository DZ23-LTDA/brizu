/**
 * Recompensas de fidelidade criadas e editadas pelo servidor.
 *
 * A equipe só tem SELECT em loyalty_rewards: criar e mudar o nível mínimo passam
 * por createLoyaltyReward / setRewardMinTier, que conferem is_shop_manager (do
 * usuário logado, nesta loja) e gravam com o cliente administrativo filtrando a
 * loja. A validação por tipo é do servidor (zod discriminado por kind).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const LOJA_A = "3a674076-695b-4c1c-8350-96920ad25824";
const LOJA_B = "4b785187-7a6c-4d2d-9460-a7a31be36935";
const GERENTE = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const SERVICO_A = "9d3e4f50-6172-4c83-8d94-ae05f6071823";
const SERVICO_B = "ae4f5061-7283-4d94-8ea5-bf1607182934";
const SERVICO_INATIVO_A = "bf506172-8394-4ea5-9fb6-c01718293a45";
const RECOMPENSA_A = "8c2d3e4f-5061-4b72-8c83-9d94e5f60712";
const RECOMPENSA_B = "7b1c2d3e-4f50-4a61-8b72-9c83d4e5f601";

type Escrita = { tabela: string; op: string; valores?: unknown; filtros: Record<string, unknown> };

const estado = vi.hoisted(() => ({
  escritas: [] as Escrita[],
  // gerência: só GERENTE, só na LOJA_A
  gestores: [] as Array<{ shop: string; user: string }>,
  // corrida: outra tentativa da MESMA intenção grava entre o replay e o INSERT
  corrida: null as null | Record<string, unknown>,
}));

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

const SERVICOS = [
  { id: SERVICO_A, shop_id: LOJA_A, active: true },
  { id: SERVICO_B, shop_id: LOJA_B, active: true },
  { id: SERVICO_INATIVO_A, shop_id: LOJA_A, active: false },
];
const RECOMPENSAS_INICIAIS = [
  { id: RECOMPENSA_A, shop_id: LOJA_A },
  { id: RECOMPENSA_B, shop_id: LOJA_B },
];
let RECOMPENSAS: Array<Record<string, unknown>> = [...RECOMPENSAS_INICIAIS];

// cliente administrativo de mentira: filtra de verdade e registra as escritas
const admin = {
  from(tabela: string) {
    const reg: Escrita = { tabela, op: "select", filtros: {} };
    const linhas = () =>
      (tabela === "services" ? SERVICOS : tabela === "loyalty_rewards" ? RECOMPENSAS : []).filter(
        (l) =>
          Object.entries(reg.filtros).every(([c, v]) => (l as Record<string, unknown>)[c] === v),
      );
    const q = {
      select: () => q,
      insert: (valores: unknown) => {
        reg.op = "insert";
        reg.valores = valores;
        estado.escritas.push(reg);
        return q;
      },
      update: (valores: unknown) => {
        reg.op = "update";
        reg.valores = valores;
        estado.escritas.push(reg);
        return q;
      },
      eq: (c: string, v: unknown) => {
        reg.filtros[c] = v;
        return q;
      },
      maybeSingle: () => Promise.resolve({ data: linhas()[0] ?? null, error: null }),
      single: () => {
        // INSERT em loyalty_rewards com o índice único (shop_id, idempotency_key)
        const v = reg.valores as Record<string, unknown>;
        if (estado.corrida) {
          RECOMPENSAS.push(estado.corrida);
          estado.corrida = null;
        }
        if (
          v.idempotency_key &&
          RECOMPENSAS.some(
            (r) => r.shop_id === v.shop_id && r.idempotency_key === v.idempotency_key,
          )
        ) {
          return Promise.resolve({
            data: null,
            error: { code: "23505", message: "duplicate key" },
          });
        }
        const id = `rw-${RECOMPENSAS.length + 1}`;
        RECOMPENSAS.push({ id, ...v });
        return Promise.resolve({ data: { id }, error: null });
      },
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
        Promise.resolve({ data: reg.op === "update" ? linhas() : [], error: null }).then(ok, falha),
    };
    return q;
  },
};
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: admin }));

const { createLoyaltyReward, setRewardMinTier } = await import("@/lib/clientes/loyalty.functions");
const { NIVEIS_AINDA_NAO_SOBEM } = await import("@/lib/clientes/loyalty-mensagens");

// contexto do usuário logado: is_shop_manager confere a gerência DELE nesta loja
const contexto = (user = GERENTE) => ({
  userId: user,
  supabase: {
    rpc: (_fn: string, args: { _shop_id: string; _user_id: string }) =>
      Promise.resolve({
        data: estado.gestores.some((g) => g.shop === args._shop_id && g.user === args._user_id),
        error: null,
      }),
  },
});

const base = { name: "Recompensa", minTier: "bronze", costPoints: 100 } as const;
const criar = (shopId: string, extra: Record<string, unknown>) =>
  (
    createLoyaltyReward as unknown as (
      a: unknown,
    ) => Promise<{ ok: boolean; id: string; repetida: boolean }>
  )({
    data: { shopId, ...base, ...extra },
    context: contexto(),
  });
const insercoes = () => estado.escritas.filter((e) => e.op === "insert");

beforeEach(() => {
  estado.escritas = [];
  estado.gestores = [{ shop: LOJA_A, user: GERENTE }];
  estado.corrida = null;
  RECOMPENSAS = [...RECOMPENSAS_INICIAIS];
});

describe("createLoyaltyReward", () => {
  it("gerente de OUTRA loja é recusado e nada é gravado", async () => {
    await expect(criar(LOJA_B, { kind: "discount", discountPct: 10 })).rejects.toThrow(
      /dona, o admin ou o gerente/,
    );
    expect(estado.escritas).toEqual([]);
  });

  it("serviço de outra loja (ou inativo) é recusado e nada é gravado", async () => {
    await expect(criar(LOJA_A, { kind: "service", serviceId: SERVICO_B })).rejects.toThrow(
      /serviço ativo deste estabelecimento/,
    );
    await expect(criar(LOJA_A, { kind: "service", serviceId: SERVICO_INATIVO_A })).rejects.toThrow(
      /serviço ativo deste estabelecimento/,
    );
    expect(insercoes()).toEqual([]);
  });

  it("desconto fora da faixa de 1 a 100 é recusado", async () => {
    await expect(criar(LOJA_A, { kind: "discount", discountPct: 0 })).rejects.toThrow();
    await expect(criar(LOJA_A, { kind: "discount", discountPct: 101 })).rejects.toThrow();
    await expect(criar(LOJA_A, { kind: "discount" })).rejects.toThrow();
    // desconto de graça (0 ponto) seria resgate sem débito
    await expect(
      criar(LOJA_A, { kind: "discount", discountPct: 10, costPoints: 0 }),
    ).rejects.toThrow();
    expect(insercoes()).toEqual([]);
  });

  it("cashback sem valor e produto sem custo algum são recusados", async () => {
    await expect(criar(LOJA_A, { kind: "cashback", costCashbackCents: 0 })).rejects.toThrow();
    // cashback é pago só com saldo de cashback: pontos junto são recusados
    await expect(
      criar(LOJA_A, { kind: "cashback", costPoints: 100, costCashbackCents: 2000 }),
    ).rejects.toThrow();
    await expect(
      criar(LOJA_A, { kind: "product", costPoints: 0, costCashbackCents: 0 }),
    ).rejects.toThrow();
    expect(insercoes()).toEqual([]);
  });

  it("caso feliz de cada tipo grava os campos do tipo, sempre na loja pedida", async () => {
    await criar(LOJA_A, { kind: "discount", discountPct: 15 });
    await criar(LOJA_A, { kind: "service", serviceId: SERVICO_A });
    await criar(LOJA_A, { kind: "product", costCashbackCents: 500 });
    await criar(LOJA_A, { kind: "cashback", costPoints: 0, costCashbackCents: 2000 });
    const gravadas = insercoes().map((e) => e.valores as Record<string, unknown>);
    expect(gravadas).toHaveLength(4);
    for (const g of gravadas) expect(g).toMatchObject({ shop_id: LOJA_A, min_tier: "bronze" });
    expect(gravadas[0]).toMatchObject({ kind: "discount", discount_pct: 15, service_id: null });
    expect(gravadas[1]).toMatchObject({
      kind: "service",
      service_id: SERVICO_A,
      discount_pct: null,
    });
    expect(gravadas[2]).toMatchObject({ kind: "product", cost_cashback_cents: 500 });
    expect(gravadas[3]).toMatchObject({ kind: "cashback", cost_cashback_cents: 2000 });
  });

  it.each(["silver", "gold", "vip"])(
    "nível mínimo %s é recusado com a frase do painel e nada é gravado (os níveis ainda não sobem)",
    async (minTier) => {
      await expect(criar(LOJA_A, { kind: "discount", discountPct: 10, minTier })).rejects.toThrow(
        NIVEIS_AINDA_NAO_SOBEM,
      );
      expect(estado.escritas).toEqual([]);
    },
  );

  it("nível fora da hierarquia é recusado", async () => {
    await expect(
      criar(LOJA_A, { kind: "discount", discountPct: 10, minTier: "platina" }),
    ).rejects.toThrow();
  });
});

describe("createLoyaltyReward com chave de intenção", () => {
  const CHAVE = "intencao-criar-0001";
  const desconto = { kind: "discount", discountPct: 10, idempotencyKey: CHAVE };

  it("a mesma chave (retry) devolve a recompensa já criada, sem segundo INSERT", async () => {
    const primeira = await criar(LOJA_A, desconto);
    const segunda = await criar(LOJA_A, desconto);
    expect(segunda).toEqual({ ok: true, id: primeira.id, repetida: true });
    expect(insercoes()).toHaveLength(1);
    expect((insercoes()[0].valores as Record<string, unknown>).idempotency_key).toBe(CHAVE);
  });

  it("retry depois de o nível ter sido editado ainda é a mesma intenção", async () => {
    const primeira = await criar(LOJA_A, desconto);
    // alguém muda o nível mínimo antes do retry (resposta da criação perdida)
    const linha = RECOMPENSAS.find((r) => r.id === primeira.id)!;
    linha.min_tier = "gold";
    await expect(criar(LOJA_A, desconto)).resolves.toEqual({
      ok: true,
      id: primeira.id,
      repetida: true,
    });
    expect(insercoes()).toHaveLength(1);
  });
  it("a mesma chave com outro conteúdo é recusada", async () => {
    await criar(LOJA_A, desconto);
    await expect(criar(LOJA_A, { ...desconto, discountPct: 20 })).rejects.toThrow(
      /já foi feita com outros dados/,
    );
    expect(insercoes()).toHaveLength(1);
  });

  it("corrida (a outra tentativa grava antes do INSERT): devolve a vencedora", async () => {
    estado.corrida = {
      id: "vencedora",
      shop_id: LOJA_A,
      idempotency_key: CHAVE,
      name: "Recompensa",
      description: null,
      min_tier: "silver",
      kind: "discount",
      cost_points: 100,
      cost_cashback_cents: 0,
      discount_pct: 10,
      service_id: null,
    };
    await expect(criar(LOJA_A, desconto)).resolves.toEqual({
      ok: true,
      id: "vencedora",
      repetida: true,
    });
  });

  it("a mesma chave em outra loja é outra intenção", async () => {
    estado.gestores.push({ shop: LOJA_B, user: GERENTE });
    const a = await criar(LOJA_A, desconto);
    const b = await criar(LOJA_B, desconto);
    expect(b.id).not.toBe(a.id);
    expect(insercoes()).toHaveLength(2);
  });
});
describe("setRewardMinTier", () => {
  const mudar = (shopId: string, rewardId: string, minTier: string) =>
    (setRewardMinTier as unknown as (a: unknown) => Promise<{ ok: boolean }>)({
      data: { shopId, rewardId, minTier },
      context: contexto(),
    });

  it("baixa para Bronze a recompensa da própria loja, filtrando a loja", async () => {
    await expect(mudar(LOJA_A, RECOMPENSA_A, "bronze")).resolves.toEqual({ ok: true });
    const u = estado.escritas.find((e) => e.op === "update")!;
    expect(u.valores).toEqual({ min_tier: "bronze" });
    expect(u.filtros).toMatchObject({ id: RECOMPENSA_A, shop_id: LOJA_A });
  });

  it("recompensa de outra loja não muda (nenhuma linha casa)", async () => {
    await expect(mudar(LOJA_A, RECOMPENSA_B, "bronze")).rejects.toThrow(
      /não encontrada neste estabelecimento/,
    );
  });

  it("quem não gere a loja ouve a recusa de permissão, mesmo pedindo nível acima de Bronze", async () => {
    await expect(mudar(LOJA_B, RECOMPENSA_B, "gold")).rejects.toThrow(/gerente/);
    expect(estado.escritas).toEqual([]);
  });

  it("quem não gere a loja é recusado antes de qualquer escrita", async () => {
    await expect(mudar(LOJA_B, RECOMPENSA_B, "bronze")).rejects.toThrow(/gerente/);
    expect(estado.escritas).toEqual([]);
  });

  it.each(["silver", "gold", "vip"])(
    "subir para %s é recusado com a frase do painel, sem escrita (os níveis ainda não sobem)",
    async (minTier) => {
      await expect(mudar(LOJA_A, RECOMPENSA_A, minTier)).rejects.toThrow(NIVEIS_AINDA_NAO_SOBEM);
      expect(estado.escritas).toEqual([]);
    },
  );
});
