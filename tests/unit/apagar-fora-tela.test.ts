import { beforeEach, expect, it, vi } from "vitest";

// O que a plataforma lê sobre o que falta apagar (R64-G): só super_admin, e o link certo da Stripe em cada ambiente.
const m = vi.hoisted(() => ({
  superAdmin: true,
  ambiente: "sandbox" as string | Error,
  falhas: { data: [] as unknown[] | null, error: null as null | { code: string } },
  rpcs: [] as string[],
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!m.superAdmin) throw new Error("forbidden");
  },
}));
vi.mock("@/lib/financeiro/stripe.server", () => ({
  ambienteStripe: () => {
    if (m.ambiente instanceof Error) throw m.ambiente;
    return m.ambiente;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string) => {
      m.rpcs.push(nome);
      return nome === "brizu_falhas_apagar_fora"
        ? Promise.resolve(m.falhas)
        : { maybeSingle: async () => ({ data: {}, error: null }) };
    },
  },
}));

import { lerFaltaApagarFora } from "@/lib/lgpd/apagar-fora.functions";

const ler = lerFaltaApagarFora as unknown as (a: {
  context: unknown;
}) => Promise<{ falhas: { link: string | null }[] }>;
const falha = (cadastro: string | null, ambiente: string | null) => ({
  tipo: "stripe_conta",
  cadastro,
  ambiente,
  estabelecimento: null,
  motivo: "x",
});
const links = async () => (await ler({ context: {} })).falhas.map((f) => f.link);

beforeEach(() => {
  Object.assign(m, { superAdmin: true, ambiente: "sandbox", rpcs: [] });
  m.falhas = {
    data: [falha("cus_1", null), falha("cus_2", "live"), falha(null, null)],
    error: null,
  };
});

it("o link abre o cadastro no ambiente em que ele nasceu", async () => {
  const base = "https://dashboard.stripe.com";
  expect(await links()).toEqual([`${base}/test/customers/cus_1`, `${base}/customers/cus_2`, null]);
  m.ambiente = "live";
  expect((await links())[0]).toBe(`${base}/customers/cus_1`);
});

it("ATAQUE: a Stripe mal configurada, que é um dos casos a mostrar, não derruba a tela", async () => {
  m.ambiente = new Error("STRIPE_ENV_INVALID");
  expect(await links()).toEqual([null, "https://dashboard.stripe.com/customers/cus_2", null]);
});

it("ATAQUE: quem não é da plataforma não lê nada, e falha de leitura é erro", async () => {
  m.falhas = { data: null, error: { code: "x" } };
  await expect(ler({ context: {} })).rejects.toThrow(/Não foi possível conferir/);
  m.rpcs = [];
  m.superAdmin = false;
  await expect(ler({ context: {} })).rejects.toThrow("forbidden");
  expect(m.rpcs).toEqual([]);
});
