import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = {
  shop_id: string;
  user_id: string;
  stripe_customer_id: string;
  status: string;
  cancel_at_period_end: boolean | null;
  environment: string;
};
const m = vi.hoisted(() => ({
  linhas: [] as unknown[],
  erroDaLeitura: null as { message: string } | null,
  dona: true as boolean | null,
  erroDaDona: null as { message: string } | null,
  origem: null as string | null,
  criarCliente: vi.fn(),
  abrirPortal: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: () => Promise.resolve({ data: m.dona, error: m.erroDaDona }),
    from: (tabela: string) => {
      const filtros: Record<string, string> = {};
      const q = {
        select: () => q,
        eq: (coluna: string, valor: string) => {
          filtros[coluna] = valor;
          return q;
        },
        in: () => q,
        neq: () => Promise.resolve({ data: [], error: null }),
        order: () =>
          Promise.resolve(
            m.erroDaLeitura
              ? { data: null, error: m.erroDaLeitura }
              : {
                  data: (m.linhas as Linha[]).filter((l) =>
                    Object.entries(filtros).every(([c, v]) => l[c as keyof Linha] === v),
                  ),
                  error: null,
                },
          ),
        maybeSingle: () =>
          Promise.resolve({
            data: tabela === "shops" ? { plan_origem: m.origem } : null,
            error: null,
          }),
      };
      return q;
    },
  },
}));
vi.mock("@/lib/financeiro/stripe.server", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/stripe.server")>()),
  ambienteStripe: () => "sandbox",
  origemDoCheckout: () => "https://brizu.exemplo",
  createStripeClient: () => ({
    customers: { create: m.criarCliente },
    billingPortal: { sessions: { create: m.abrirPortal } },
  }),
}));

const { lerCobrancaDaLoja } = await import("@/lib/financeiro/billing/cartao-e-faturas.server");
const { openStripePortal } = await import("@/lib/financeiro/billing.server");
const { conteudoDeCartaoEFaturas, renovacaoNoCartao } =
  await import("@/lib/financeiro/billing/cartao-e-faturas");

const linha = (troca: Partial<Linha> = {}): Linha => ({
  shop_id: "loja",
  user_id: "dona",
  stripe_customer_id: "cus_dona",
  status: "active",
  cancel_at_period_end: false,
  environment: "sandbox",
  ...troca,
});

beforeEach(() => {
  m.linhas = [];
  m.erroDaLeitura = null;
  m.dona = true;
  m.erroDaDona = null;
  m.origem = null;
  m.criarCliente.mockReset();
  m.abrirPortal.mockReset().mockResolvedValue({ url: "https://portal.exemplo/s" });
});

describe("abrir o portal do cartão e das faturas", () => {
  it("abre o cadastro da dona e volta para Minha Assinatura", async () => {
    m.linhas = [linha()];
    await expect(openStripePortal("loja", "dona")).resolves.toEqual({
      portalUrl: "https://portal.exemplo/s",
    });
    expect(m.abrirPortal).toHaveBeenCalledWith({
      customer: "cus_dona",
      return_url: "https://brizu.exemplo/escolher-contexto?loja=loja&tela=assinaturas",
    });
  });

  it("sem cadastro: recusa e não cria cliente no provedor", async () => {
    await expect(openStripePortal("loja", "dona")).rejects.toThrow("SEM_CADASTRO_NO_PROVEDOR");
    expect(m.criarCliente).not.toHaveBeenCalled();
    expect(m.abrirPortal).not.toHaveBeenCalled();
  });

  it("leitura que falha não vira 'sem cadastro' nem cliente novo", async () => {
    m.erroDaLeitura = { message: "fora do ar" };
    await expect(openStripePortal("loja", "dona")).rejects.toThrow("COBRANCA_INDISPONIVEL");
    expect(m.criarCliente).not.toHaveBeenCalled();
  });

  it("a nova dona não abre o cartão e as faturas de quem contratou antes", async () => {
    m.linhas = [linha({ user_id: "dona-anterior" })];
    await expect(openStripePortal("loja", "dona")).rejects.toThrow("FORBIDDEN");
    m.linhas = [linha({ user_id: "dona-anterior", status: "canceled" })];
    await expect(openStripePortal("loja", "dona")).rejects.toThrow("SEM_CADASTRO_NO_PROVEDOR");
    expect(m.abrirPortal).not.toHaveBeenCalled();
  });

  it("a assinatura que cobra vem antes da encerrada, mesmo mais antiga", async () => {
    m.linhas = [linha({ status: "canceled", stripe_customer_id: "cus_velho" }), linha()];
    await openStripePortal("loja", "dona");
    expect(m.abrirPortal.mock.calls[0][0].customer).toBe("cus_dona");
  });

  it("dona de duas lojas: abre só o cadastro da loja pedida", async () => {
    m.linhas = [linha({ shop_id: "outra-loja", stripe_customer_id: "cus_da_outra" }), linha()];
    await openStripePortal("loja", "dona");
    expect(m.abrirPortal.mock.calls[0][0].customer).toBe("cus_dona");
    m.linhas = [linha({ shop_id: "outra-loja" })];
    await expect(openStripePortal("loja", "dona")).rejects.toThrow("SEM_CADASTRO_NO_PROVEDOR");
  });

  it("cadastro do outro ambiente do provedor não vale", async () => {
    m.linhas = [linha({ environment: "live" })];
    await expect(openStripePortal("loja", "dona")).rejects.toThrow("SEM_CADASTRO_NO_PROVEDOR");
  });
});

describe("situação da cobrança para a tela", () => {
  it("quem não é a dona principal não recebe a situação", async () => {
    m.linhas = [linha()];
    for (const resposta of [false, null]) {
      m.dona = resposta;
      await expect(lerCobrancaDaLoja("loja", "gerente", "sandbox")).resolves.toEqual({
        situacao: "nao_e_dona",
      });
    }
  });

  it("falha ao conferir a dona é erro, não recusa", async () => {
    m.erroDaDona = { message: "fora do ar" };
    await expect(lerCobrancaDaLoja("loja", "dona", "sandbox")).rejects.toThrow(
      "COBRANCA_INDISPONIVEL",
    );
  });

  it("o id do cliente no provedor não sai do servidor", async () => {
    m.linhas = [linha({ status: "past_due" })];
    const lida = await lerCobrancaDaLoja("loja", "dona", "sandbox");
    expect(lida).toEqual({
      situacao: "com_cadastro",
      assinatura: "past_due",
      cancelaNoFim: false,
    });
  });

  it("plano liberado pela equipe: sem cadastro, com a origem", async () => {
    m.origem = "manual";
    await expect(lerCobrancaDaLoja("loja", "dona", "sandbox")).resolves.toEqual({
      situacao: "sem_cadastro",
      origem: "manual",
    });
  });
});

describe("texto e botão de cada estado", () => {
  const cadastro = (assinatura: string, cancelaNoFim = false) =>
    ({ situacao: "com_cadastro", assinatura, cancelaNoFim }) as const;
  const sem = (origem: string | null) => ({ situacao: "sem_cadastro", origem }) as const;

  it.each([
    ["pagando", cadastro("active"), "FULL", /Troque o cartão, baixe as faturas/, true],
    ["cancelamento marcado", cadastro("active", true), "FULL", /não será renovada/, true],
    ["atrasada", cadastro("past_due"), "GRACE", /não foi aprovado/, true],
    ["sem pagar", cadastro("unpaid"), "RESTRICTED", /não está confirmado/, true],
    ["cancelada", cadastro("canceled"), "RESTRICTED", /foi cancelada/, true],
    ["1º pagamento não feito", cadastro("incomplete_expired"), "TRIAL", /primeiro pagamento/, true],
    ["pausada", cadastro("paused"), "RESTRICTED", /está pausada/, true],
    ["status novo do provedor", cadastro("novo"), "RESTRICTED", /Veja as faturas/, true],
    ["em teste", sem(null), "TRIAL", /teste grátis/, false],
    ["no Pix", sem("woovi"), "FULL", /pago por Pix/, false],
    ["liberado pela equipe", sem("manual"), "FULL", /liberado pela equipe/, false],
    ["vencida e sem cartão", sem("manual"), "RESTRICTED", /não está em dia/, false],
    ["estado não lido", sem("manual"), null, /Não há cartão cadastrado/, false],
    [
      "de outra pessoa",
      { situacao: "de_outra_pessoa", acaba: false } as const,
      "FULL",
      /outra pessoa/,
      false,
    ],
    [
      "paga pela dona anterior, sem renovar",
      { situacao: "de_outra_pessoa", acaba: true } as const,
      "FULL",
      /assine no seu nome/,
      false,
    ],
    [
      "cadastro misturado",
      { situacao: "cadastro_misturado", assinatura: "active", cancelaNoFim: false } as const,
      "FULL",
      /outra pessoa.*suporte/,
      false,
    ],
    ["não é a dona", { situacao: "nao_e_dona" } as const, "FULL", /Só a dona/, false],
  ])("%s", (_nome, cobranca, acesso, texto, abre) => {
    const conteudo = conteudoDeCartaoEFaturas(cobranca, acesso);
    expect(conteudo.texto).toMatch(texto);
    expect(conteudo.abre).toBe(abre);
  });

  it("a renovação só é prometida quando vai acontecer", () => {
    expect(renovacaoNoCartao(cadastro("active"))).toBe("renova");
    expect(renovacaoNoCartao(cadastro("active", true))).toBe("termina");
    expect(renovacaoNoCartao(cadastro("past_due"))).toBe("atrasada");
    expect(renovacaoNoCartao(cadastro("unpaid"))).toBe("atrasada");
    expect(renovacaoNoCartao(cadastro("paused"))).toBe("pausada");
    expect(renovacaoNoCartao(cadastro("canceled"))).toBe("nao");
    expect(renovacaoNoCartao({ situacao: "de_outra_pessoa", acaba: false })).toBe(
      "de_outra_pessoa",
    );
    expect(renovacaoNoCartao({ situacao: "de_outra_pessoa", acaba: true })).toBe(
      "paga_pela_anterior",
    );
    // o cadastro não abre, mas a cobrança dela continua: a tela não pode dizer que não há renovação
    expect(renovacaoNoCartao({ ...cadastro("active"), situacao: "cadastro_misturado" })).toBe(
      "renova",
    );
    expect(renovacaoNoCartao(undefined)).toBe("nao");
  });
});
