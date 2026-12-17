import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Correção 2 (parte b), achado do Codex: a cobrança por falta escolhia o ambiente
// da Stripe pelo payload de quem chama. Agora é sempre o do deploy.

const criados = vi.hoisted(() => ({ envs: [] as string[], falha: null as unknown }));
vi.mock("@/lib/financeiro/stripe.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/stripe.server")>()),
  createStripeClient: (env: string) => {
    if (criados.falha) throw criados.falha;
    criados.envs.push(env);
    return { fake: true };
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// O 1º import do módulo (com toda a cadeia do servidor) leva 5-6 s a frio no
// contêiner: passava do prazo padrão de 5 s e o teste seguinte herdava o import
// ainda em andamento. Aquece uma vez aqui, com prazo próprio; os testes reusam
// o módulo já carregado (o ambiente é lido na chamada, não no import).
beforeAll(async () => {
  await import("@/lib/financeiro/revenue-charges.functions");
}, 60_000);

afterEach(() => {
  vi.unstubAllEnvs();
  criados.envs = [];
  criados.falha = null;
});

describe("cobrança por falta: ambiente da Stripe é o do deploy, nunca o do payload", () => {
  it("sem ambiente pedido: usa o do deploy", async () => {
    vi.stubEnv("STRIPE_ENV", "sandbox");
    const { stripeDoDeploy } = await import("@/lib/financeiro/revenue-charges.functions");
    expect((await stripeDoDeploy()).ok).toBe(true);
    expect(criados.envs).toEqual(["sandbox"]);
  });

  it("ambiente pedido igual ao do deploy: aceito", async () => {
    vi.stubEnv("STRIPE_ENV", "live");
    const { stripeDoDeploy } = await import("@/lib/financeiro/revenue-charges.functions");
    expect((await stripeDoDeploy("live")).ok).toBe(true);
    expect(criados.envs).toEqual(["live"]);
  });

  it("ambiente pedido DIFERENTE: recusado, nenhum cliente da Stripe criado", async () => {
    vi.stubEnv("STRIPE_ENV", "sandbox");
    const { stripeDoDeploy } = await import("@/lib/financeiro/revenue-charges.functions");
    const r = await stripeDoDeploy("live");
    expect(r.ok).toBe(false);
    // motivo distinto: não é "indisponível no momento" (não passa sozinho)
    expect(!r.ok && r.error).toMatch(/ambiente de pagamento pedido/);
    expect(criados.envs).toEqual([]);
  });

  it("ambiente do deploy mal configurado: erro de configuração (não 'indisponível'), nenhum cliente criado", async () => {
    vi.stubEnv("STRIPE_ENV", "producao");
    const { stripeDoDeploy } = await import("@/lib/financeiro/revenue-charges.functions");
    const r = await stripeDoDeploy();
    expect(r.ok).toBe(false);
    // configuração errada não se passa por "indisponível no momento"
    expect(!r.ok && r.error).toMatch(/configuração de pagamento/);
    expect(!r.ok && r.error).not.toMatch(/indisponível/);
    expect(criados.envs).toEqual([]);
  });

  it("SÓ chave ausente (STRIPE_NOT_CONFIGURED) é 'indisponível'", async () => {
    vi.stubEnv("STRIPE_ENV", "sandbox");
    const { ErroConfigStripe } = await import("@/lib/financeiro/stripe.server");
    criados.falha = new ErroConfigStripe("STRIPE_NOT_CONFIGURED", "x is not configured");
    const { stripeDoDeploy } = await import("@/lib/financeiro/revenue-charges.functions");
    const r = await stripeDoDeploy();
    expect(!r.ok && r.error).toMatch(/indisponível no momento/);
  });

  it.each(["STRIPE_KEY_CONFLICT", "STRIPE_KEY_INVALID", "STRIPE_KEY_ENV_MISMATCH"] as const)(
    "chave com problema (%s): erro de configuração, nunca 'indisponível'",
    async (code) => {
      vi.stubEnv("STRIPE_ENV", "sandbox");
      const { ErroConfigStripe } = await import("@/lib/financeiro/stripe.server");
      criados.falha = new ErroConfigStripe(code, "chave errada");
      const { stripeDoDeploy } = await import("@/lib/financeiro/revenue-charges.functions");
      const r = await stripeDoDeploy();
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toMatch(/configuração de pagamento/);
      expect(!r.ok && r.error).not.toMatch(/indisponível/);
    },
  );
});
