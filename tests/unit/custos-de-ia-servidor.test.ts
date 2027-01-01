import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinhaDeUso } from "@/lib/plataforma/custo-de-ia";
import { custosDeIa } from "@/lib/plataforma/custos-de-ia.server";

import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  from: null as unknown as ReturnType<
    typeof import("../setup/supabase-mock").makeSupabaseMock
  >["from"],
  usos: [] as unknown[],
  mes: null as unknown,
  erroNaSoma: null as null | { message: string },
  whatsapp: {
    centavos_por_mensagem: null as number | null,
    mensagens: {} as Record<string, number>,
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (t: string) => estado.from(t),
    rpc: (nome: string, args: { _mes: string }) => {
      if (nome === "brizu_plataforma_whatsapp_do_mes")
        return Promise.resolve({ data: estado.whatsapp, error: null });
      estado.mes = args._mes;
      const consulta = {
        order: () => consulta,
        range: async (de: number, ate: number) => ({
          data: estado.usos.slice(de, ate + 1),
          error: estado.erroNaSoma,
        }),
      };
      return consulta;
    },
  },
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler: (h: unknown) => h,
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

const AGORA = new Date("2026-12-27T12:00:00Z");
const loja = (id: string, mudanca = {}) => ({
  id,
  name: `Loja ${id}`,
  plan: "pro",
  plan_status: "active",
  plan_cycle: "monthly",
  ...mudanca,
});
const uso = (shop_id: string | null, milhoes: number, mudanca: Partial<LinhaDeUso> = {}) => ({
  shop_id,
  feature: "sofia_whatsapp",
  provider: "openai",
  model: "gpt-6-luna",
  chamadas: 1,
  sem_medida: 0,
  perdidos: 0,
  prompt_tokens: 0,
  cached_tokens: 0,
  completion_tokens: milhoes * 1_000_000,
  audio_segundos: 0,
  caracteres: 0,
  ...mudanca,
});

function banco(
  tabelas: Record<string, Array<Record<string, unknown>>>,
  usos: unknown[] = [],
  erros: Record<string, { message: string }> = {},
) {
  estado.from = makeSupabaseMock(
    {
      shops: [],
      subscription_overrides: [],
      stripe_subscriptions: [],
      pix_charges: [],
      ai_usage_logs: [],
      rate_limit_buckets: [],
      ...tabelas,
    },
    { erros },
  ).from;
  estado.usos = usos;
}
const ler = async (mes = "2026-12") => {
  const r = await custosDeIa(mes, AGORA);
  return { ...r, por: Object.fromEntries(r.itens.map((i) => [i.id, i])) };
};
beforeEach(() => {
  estado.erroNaSoma = null;
  banco({});
});

describe("quanto o estabelecimento paga por mês", () => {
  it("o preço do plano dividido pelo ciclo; teste, cancelado e gratuito não pagam", async () => {
    banco({
      shops: [
        loja("mensal"),
        loja("anual", { plan_cycle: "yearly" }),
        loja("atrasado", { plan_status: "past_due" }),
        loja("teste", { plan_status: "trialing" }),
        loja("cancelado", { plan_status: "canceled" }),
        loja("gratis", { plan: "free" }),
      ],
    });
    const { por } = await ler();
    expect(Object.fromEntries(Object.entries(por).map(([id, i]) => [id, i.pagaCentavos]))).toEqual({
      mensal: 10990,
      anual: 7693,
      atrasado: 10990,
      teste: 0,
      cancelado: 0,
      gratis: 0,
    });
  });

  it("com concessão, o plano gravado é o concedido: vale o que paga de fato mais o valor lançado", async () => {
    const concessao = (shop_id: string, mudanca = {}) => ({
      id: shop_id,
      shop_id,
      active: true,
      action: "upgrade",
      amount_cents: 0,
      expires_at: null,
      ...mudanca,
    });
    const pix = (shop_id: string, ativa_ate: string) => ({
      id: shop_id,
      shop_id,
      status: "paid",
      plan_code: "starter_monthly",
      ativa_ate,
      paid_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
    });
    banco({
      shops: ["cortesia", "stripe", "pix", "pix-vencido", "valor", "vencida", "bloqueio"].map(
        (id) => loja(id, { plan: "premium" }),
      ),
      subscription_overrides: [
        concessao("cortesia"),
        concessao("stripe"),
        concessao("pix"),
        concessao("pix-vencido"),
        concessao("valor", { amount_cents: 5000 }),
        concessao("vencida", { expires_at: "2026-12-01T00:00:00Z" }),
        concessao("bloqueio", { action: "block" }),
      ],
      stripe_subscriptions: [
        {
          id: "s1",
          shop_id: "stripe",
          status: "active",
          price_id: "price_1UenoUFjgm63X9Z46NxPyDot",
        },
        {
          id: "s2",
          shop_id: "cortesia",
          status: "canceled",
          price_id: "price_1UenoUFjgm63X9Z46NxPyDot",
        },
      ],
      pix_charges: [pix("pix", "2027-01-10T00:00:00Z"), pix("pix-vencido", "2026-12-20T00:00:00Z")],
    });
    const { por } = await ler();
    expect(Object.fromEntries(Object.entries(por).map(([id, i]) => [id, i.pagaCentavos]))).toEqual({
      cortesia: 0,
      stripe: 7990,
      pix: 7990,
      "pix-vencido": 0,
      valor: 5000,
      vencida: 16450,
      bloqueio: 16450,
    });
  });
});

it("quem mais passa do que paga vem primeiro, e o uso sem estabelecimento é da plataforma", async () => {
  banco({ shops: [loja("a"), loja("b"), loja("c")] }, [uso("a", 1), uso("b", 80), uso(null, 2)]);
  const r = await ler();
  expect(r.itens.map((i) => [i.id, i.nivel])).toEqual([
    ["b", "prejuizo"],
    ["a", "normal"],
    ["c", "normal"],
  ]);
  expect(r.por.b!.margemCentavos).toBe(10990 - r.por.b!.gasto.centavos);
  expect(r.daPlataforma).toMatchObject({ chamadas: 1, parcial: false });
  expect(estado.mes).toBe("2026-12-01");
});

it("mais de mil linhas de uso: nenhuma fica de fora", async () => {
  banco(
    { shops: [loja("a")] },
    Array.from({ length: 1500 }, () => uso("a", 0)),
  );
  expect((await ler()).por.a!.gasto.chamadas).toBe(1500);
});

it("teto: conta o mês corrente, pela chave que a Sofia usa; mês passado não tem contador", async () => {
  const balde = (key: string, count: number) => ({ key, count });
  banco({
    shops: [loja("a")],
    rate_limit_buckets: [
      balde("sofia-wa:resposta:mes:a:2026-12", 5000),
      balde("sofia-wa:audio:mes:a:2026-12", 7),
      balde("sofia-wa:resposta:mes:a:2026-11", 9),
    ],
  });
  expect((await ler()).por.a!.teto).toEqual({ resposta: 5000, audio: 7 });
  expect((await ler("2026-11")).por.a!.teto).toBeNull();
});

it("sem áudio e voz: os meses anteriores ao primeiro registro com essa medida", async () => {
  expect((await ler()).semAudioEVoz).toBe(true);
  banco({
    // 23h de 30/11 em Brasília
    ai_usage_logs: [{ created_at: "2026-12-01T02:00:00Z", audio_segundos: 4, caracteres: null }],
  });
  expect((await ler("2026-10")).semAudioEVoz).toBe(true);
  expect((await ler("2026-11")).semAudioEVoz).toBe(false);
  expect((await ler("2026-12")).semAudioEVoz).toBe(false);
});

it("só a super administração lê", async () => {
  const { platformCustosDeIa } = await import("@/lib/plataforma/platform-centers.functions");
  const chamar = (papel: string) =>
    (platformCustosDeIa as unknown as (a: unknown) => Promise<{ mes: string }>)({
      data: { mes: "2026-11" },
      context: { papel },
    });
  await expect(chamar("owner")).rejects.toThrow("Forbidden");
  await expect(chamar("super_admin")).resolves.toMatchObject({ mes: "2026-11" });
});

it("leitura que falha vira erro, nunca zero", async () => {
  const caiu = { message: "caiu" };
  for (const t of [
    "shops",
    "subscription_overrides",
    "stripe_subscriptions",
    "pix_charges",
    "ai_usage_logs",
    "rate_limit_buckets",
  ]) {
    banco({}, [], { [`${t}.select`]: caiu });
    await expect(ler(), t).rejects.toThrow();
  }
  banco({});
  estado.erroNaSoma = caiu;
  await expect(ler()).rejects.toThrow();
});
