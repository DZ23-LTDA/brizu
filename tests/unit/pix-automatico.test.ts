import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BILLING_CYCLES, PLAN_TIERS, priceFor } from "@/data/stripe-catalog";
import {
  falhaAntesDaSessao,
  opcoesCartaoEPix,
  STRIPE_API_VERSION_PIX,
} from "@/lib/financeiro/billing/pix-automatico";
import { criarSessaoCartaoEPix } from "@/lib/financeiro/billing/pix-automatico.server";

/*
 * Checkout só pela Stripe (cartão + Pix Automático), decisão do dono em
 * 2026-11-25. O mandato do Pix precisa do teto e do ciclo do plano: sem eles a
 * Stripe usa R$ 400/mês e o anual e o semestral falhariam.
 */
describe("opções de cartão e Pix Automático", () => {
  it("cada plano e ciclo autoriza exatamente o valor e o ciclo do plano", () => {
    const ciclo = { monthly: "monthly", sixMonth: "halfyearly", annual: "yearly" } as const;
    for (const tier of PLAN_TIERS) {
      for (const c of BILLING_CYCLES) {
        const valor = priceFor(tier, c).amountCents;
        const o = opcoesCartaoEPix(c, valor, tier);
        expect(o.payment_method_types).toEqual(["card", "pix"]);
        const m = o.payment_method_options.pix.mandate_options;
        expect(m.amount, `${tier}/${c}`).toBe(valor);
        expect(m.amount_type).toBe("maximum");
        expect(m.currency).toBe("brl");
        expect(m.payment_schedule, `${tier}/${c}`).toBe(ciclo[c]);
      }
    }
  });

  it("o anual mais caro passa do teto padrão da Stripe (por isso o teto é explícito)", () => {
    const maior = Math.max(...PLAN_TIERS.map((t) => priceFor(t, "annual").amountCents));
    expect(maior).toBeGreaterThan(40000);
  });

  it("os dois caminhos de checkout criam a sessão pelo mesmo ponto", () => {
    expect(STRIPE_API_VERSION_PIX >= "2026-04-22").toBe(true);
    // correção 2c: um serviço só cria a sessão; os dois caminhos só o chamam
    const servico = readFileSync("src/lib/financeiro/billing/checkout-do-plano.server.ts", "utf8");
    expect(servico).toContain("criarSessaoCartaoEPix(");
    expect(servico).toContain("opcoesCartaoEPix(");
    for (const arquivo of [
      "src/lib/financeiro/stripe-checkout.functions.ts",
      "src/lib/financeiro/billing.server.ts",
    ]) {
      const fonte = readFileSync(arquivo, "utf8");
      expect(fonte, arquivo).toContain("abrirCheckoutDoPlano(");
      expect(fonte, arquivo).not.toContain("criarSessaoCartaoEPix(");
      expect(fonte, arquivo).not.toContain("prices.retrieve");
    }
  });
});

describe("criação da sessão (cartão + Pix, intenção persistida, recuo)", () => {
  const base = { mode: "subscription" as const, line_items: [] };
  const pix = opcoesCartaoEPix("monthly", 10990, "Pro");
  const intencao = {
    caminho: "app" as const,
    loja: "loja-1",
    usuario: "user-1",
    preco: "price_1",
    ambiente: "sandbox" as const,
  };

  type Linha = {
    id: string;
    rodada: number;
    session_id: string | null;
    session_url: string | null;
  };
  let falharGravacao = false;
  const canceladas: string[] = [];
  const expiradas: string[] = [];
  let reservaLivre = true;
  let liberacoes = 0;
  let criacaoLivre = true;
  let soltas = 0;
  function repoFalso(inicial?: Partial<Linha>) {
    falharGravacao = false;
    reservaLivre = true;
    liberacoes = 0;
    criacaoLivre = true;
    soltas = 0;
    const linha: Linha = {
      id: "int-1",
      rodada: 1,
      session_id: null,
      session_url: null,
      ...inicial,
    };
    return {
      linha,
      repo: {
        reservar: async () => ({ ...linha }),
        novaRodada: async (_id: string, r: number) => {
          if (linha.rodada === r) {
            linha.rodada = r + 1;
            linha.session_id = null;
            linha.session_url = null;
          }
          return { ...linha };
        },
        clienteDaPessoa: async () => null,
        reservarMeio: async () => reservaLivre,
        tomarCriacao: async () => criacaoLivre,
        avancarSemSessao: async (_id: string, r: number) => {
          if (linha.rodada === r && !linha.session_id) linha.rodada = r + 1;
        },
        soltarCriacao: async () => {
          soltas++;
        },
        liberarMeio: async () => {
          liberacoes++;
        },
        gravarSessao: async (_id: string, r: number, sid: string, url: string) => {
          if (falharGravacao || linha.rodada !== r) return false;
          linha.session_id = sid;
          linha.session_url = url;
          return true;
        },
      },
    };
  }
  function stripeFalso(
    respostas: Array<() => unknown>,
    existente?: Record<string, unknown> | (() => never),
    assinatura?: Record<string, unknown>,
  ) {
    const chamadas: Array<{ params: Record<string, unknown>; opts: Record<string, unknown> }> = [];
    return {
      chamadas,
      cliente: {
        subscriptions: {
          retrieve: async () => assinatura,
          cancel: async (id: string) => {
            canceladas.push(id);
            return { id, status: "canceled" };
          },
        },
        checkout: {
          sessions: {
            retrieve: async () => (typeof existente === "function" ? existente() : existente),
            expire: async (id: string) => {
              expiradas.push(id);
              return { id, status: "expired" };
            },
            create: async (params: Record<string, unknown>, opts: Record<string, unknown>) => {
              chamadas.push({ params, opts });
              const r = respostas.shift();
              return r ? r() : { url: "https://checkout", id: "cs_novo" };
            },
          },
        },
      } as never,
    };
  }

  it("sem opções de Pix: uma sessão só, no cartão", async () => {
    const f = stripeFalso([]);
    const r = await criarSessaoCartaoEPix(
      f.cliente,
      base as never,
      null,
      intencao,
      repoFalso().repo,
    );
    expect(r).toMatchObject({ tipo: "ok" });
    expect(f.chamadas).toHaveLength(1);
    expect(f.chamadas[0]?.params).toMatchObject({ payment_method_types: ["card"] });
    expect(f.chamadas[0]?.params).not.toHaveProperty("payment_method_options");
  });

  it.each([
    ["já não renova: abre a da dona de agora", true, "ok"],
    ["encerramento ainda em andamento: espera", false, "tentar_de_novo"],
  ])("checkout pago por quem deixou de ser a dona, %s", async (_n, acaba, tipo) => {
    const paga = { id: "cs_velho", status: "complete", subscription: "sub_1", created: 1 };
    const f = stripeFalso(
      [],
      { ...paga, metadata: { userId: "anterior", price_id: "price_1" } },
      { status: "active", cancel_at_period_end: acaba },
    );
    const r0 = repoFalso();
    r0.linha.session_id = "cs_velho";
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r.tipo).toBe(tipo);
    expect(f.chamadas).toHaveLength(acaba ? 1 : 0);
  });

  it("cria com Pix, versão da API do Pix, chave da intenção e grava a sessão", async () => {
    const f = stripeFalso([]);
    const r0 = repoFalso();
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "ok", url: "https://checkout", id: "cs_novo" });
    expect(f.chamadas[0]?.opts.apiVersion).toBe(STRIPE_API_VERSION_PIX);
    expect(f.chamadas[0]?.opts.idempotencyKey).toBe("brizu-checkout:int-1:1:pix");
    expect(f.chamadas[0]?.params.payment_method_types).toEqual(["card", "pix"]);
    expect(f.chamadas[0]?.params.metadata).toMatchObject({ price_id: "price_1" });
    expect(f.chamadas[0]?.params.metadata).not.toHaveProperty("caminho");
    expect(r0.linha.session_id).toBe("cs_novo");
  });

  it("nova tentativa reaproveita a sessão aberta da intenção (sem segunda cobrança)", async () => {
    const f = stripeFalso([], {
      id: "cs_antiga",
      status: "open",
      url: "https://antiga",
      metadata: { price_id: "price_1", userId: "user-1" },
    });
    const r0 = repoFalso({ session_id: "cs_antiga", session_url: "https://antiga" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "ok", url: "https://antiga", id: "cs_antiga" });
    expect(f.chamadas).toHaveLength(0);
  });

  it("sessão anterior expirada ou concluída: nova rodada, nova chave", async () => {
    const f = stripeFalso([], { id: "cs_antiga", status: "expired", url: null });
    const r0 = repoFalso({ session_id: "cs_antiga", session_url: "https://antiga" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r.tipo).toBe("ok");
    expect(f.chamadas[0]?.opts.idempotencyKey).toBe("brizu-checkout:int-1:2:pix");
  });

  it("repetir sem sessão gravada usa a MESMA chave (a Stripe devolve a mesma sessão)", async () => {
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("rede"), { type: "StripeConnectionError" });
      },
    ]);
    const r0 = repoFalso();
    expect(await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo)).toEqual({
      tipo: "ambigua",
    });
    await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(f.chamadas[0]?.opts.idempotencyKey).toBe(f.chamadas[1]?.opts.idempotencyKey);
  });

  it("gravação da sessão não confirmada: incerta (não devolve ok)", async () => {
    const f = stripeFalso([]);
    const r0 = repoFalso();
    falharGravacao = true;
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "ambigua" });
  });

  it("sessão paga com assinatura cancelada SEM término confirmado: conferência, nunca outra", async () => {
    const f = stripeFalso(
      [() => ({ id: "cs_paga", status: "complete", url: null, subscription: "sub_c" })],
      undefined,
      { id: "sub_c", status: "canceled" },
    );
    const r0 = repoFalso();
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "indisponivel" });
    expect(r0.linha.rodada).toBe(1);
  });

  it("sessão paga com assinatura encerrada (ended_at): abre nova rodada (não fica presa)", async () => {
    const f = stripeFalso(
      [() => ({ id: "cs_paga", status: "complete", url: null, subscription: "sub_c" })],
      undefined,
      { id: "sub_c", status: "canceled", ended_at: Math.floor(Date.now() / 1000) - 3600 },
    );
    const r0 = repoFalso();
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "tentar_de_novo" });
    expect(r0.linha.rodada).toBe(2);
  });

  it("assinatura incompleta ANTIGA (Pix não autorizado): aguarda, nunca cancela nem abre outra", async () => {
    const f = stripeFalso(
      [],
      { id: "cs_paga", status: "complete", url: null, subscription: "sub_i" },
      { id: "sub_i", status: "incomplete", created: Math.floor(Date.now() / 1000) - 6 * 3600 },
    );
    const r0 = repoFalso({ session_id: "cs_paga", session_url: "https://paga" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "aguardando_pagamento" });
    expect(canceladas).toHaveLength(0);
    expect(f.chamadas).toHaveLength(0);
    expect(r0.linha.rodada).toBe(1);
  });

  it("reserva do meio ocupada (Pix Woovi pagável): não cria sessão", async () => {
    const f = stripeFalso([]);
    const r0 = repoFalso();
    reservaLivre = false;
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "aguardando_pagamento" });
    expect(f.chamadas).toHaveLength(0);
  });

  it("credencial recusada ao criar: nada foi emitido, libera a reserva e dá ERRO real (nunca 'indisponível')", async () => {
    // correção 2b: chave revogada/de outra conta é configuração errada; virar
    // "indisponível" liberaria outro meio de cobrança
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("no"), { type: "StripeAuthenticationError" });
      },
    ]);
    const r0 = repoFalso();
    await expect(
      criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo),
    ).rejects.toMatchObject({ type: "StripeAuthenticationError" });
    expect(liberacoes).toBe(1);
  });

  it("outra requisição da loja está criando: não chama a Stripe", async () => {
    const f = stripeFalso([]);
    const r0 = repoFalso();
    criacaoLivre = false;
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "tentar_de_novo" });
    expect(f.chamadas).toHaveLength(0);
  });

  it("a trava de criação é solta ao terminar (sucesso ou erro)", async () => {
    const f = stripeFalso([]);
    const r0 = repoFalso();
    await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(soltas).toBe(1);
  });

  it("limite de requisições (429) ao criar: nada foi criado, libera a reserva", async () => {
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("rate"), { type: "StripeRateLimitError", statusCode: 429 });
      },
    ]);
    const r0 = repoFalso();
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "tentar_de_novo" });
    expect(liberacoes).toBe(1);
  });

  it("chave de idempotência presa (parâmetros mudaram): avança a rodada", async () => {
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("idem"), { type: "StripeIdempotencyError" });
      },
    ]);
    const r0 = repoFalso();
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "tentar_de_novo" });
    expect(r0.linha.rodada).toBe(2);
    expect(liberacoes).toBe(0);
  });

  it("erro de transporte ao criar: a sessão pode existir, mantém a reserva", async () => {
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("net"), { type: "StripeConnectionError" });
      },
    ]);
    const r0 = repoFalso();
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "ambigua" });
    expect(liberacoes).toBe(0);
  });

  it("sessão concluída SEM assinatura há mais de 24 h: conferência manual, nunca outra rodada", async () => {
    const f = stripeFalso([], {
      id: "cs_sem",
      status: "complete",
      url: null,
      subscription: null,
      created: Math.floor(Date.now() / 1000) - 30 * 3600,
    });
    const r0 = repoFalso({ session_id: "cs_sem", session_url: "https://sem" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "indisponivel" });
    expect(r0.linha.rodada).toBe(1);
    expect(f.chamadas).toHaveLength(0);
  });

  it("incompleta que a Stripe expirou (incomplete_expired): libera nova rodada", async () => {
    const f = stripeFalso(
      [],
      { id: "cs_v", status: "complete", url: null, subscription: "sub_v" },
      { id: "sub_v", status: "incomplete_expired" },
    );
    const r0 = repoFalso({ session_id: "cs_v", session_url: "https://v" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r.tipo).toBe("ok");
    expect(r0.linha.rodada).toBe(2);
  });

  it("assinatura incompleta RECENTE (aguardando o banco): não abre outra", async () => {
    const f = stripeFalso(
      [],
      { id: "cs_p", status: "complete", url: null, subscription: "sub_r" },
      { id: "sub_r", status: "incomplete", created: Math.floor(Date.now() / 1000) - 60 },
    );
    const r0 = repoFalso({ session_id: "cs_p", session_url: "https://p" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "aguardando_pagamento" });
    expect(f.chamadas).toHaveLength(0);
  });

  it("sessão aberta de OUTRO plano da loja é expirada antes da nova (uma por loja)", async () => {
    const f = stripeFalso([], {
      id: "cs_outro",
      status: "open",
      url: "https://outro",
      metadata: { price_id: "price_outro", userId: "user-1" },
    });
    const r0 = repoFalso({ session_id: "cs_outro", session_url: "https://outro" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r.tipo).toBe("ok");
    expect(expiradas).toContain("cs_outro");
    expect(f.chamadas[0]?.opts.idempotencyKey).toBe("brizu-checkout:int-1:2:pix");
  });

  it("falha de credencial ao LER sessão existente é incerta (não libera reserva)", async () => {
    const f = stripeFalso([], () => {
      throw Object.assign(new Error("perm"), { type: "StripePermissionError" });
    });
    const r0 = repoFalso({ session_id: "cs_x", session_url: "https://x" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "ambigua" });
  });

  it.each(["StripePermissionError", "StripeAuthenticationError"])(
    "chave recusada ao criar (%s): erro real, nunca 'indisponível' (correção 2b)",
    async (type) => {
      const f = stripeFalso([
        () => {
          throw Object.assign(new Error("credencial"), { type });
        },
      ]);
      await expect(
        criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, repoFalso().repo),
      ).rejects.toMatchObject({ type });
    },
  );

  it("a chave devolve sessão já paga com assinatura ativa: já assinado", async () => {
    const f = stripeFalso(
      [() => ({ id: "cs_paga", status: "complete", url: null, subscription: "sub_9" })],
      undefined,
      { id: "sub_9", status: "active" },
    );
    const r = await criarSessaoCartaoEPix(
      f.cliente,
      base as never,
      pix,
      intencao,
      repoFalso().repo,
    );
    expect(r).toEqual({ tipo: "ja_assinado" });
  });

  it("sessão anterior paga com assinatura em vigor: não abre outra (já assinado)", async () => {
    const f = stripeFalso(
      [],
      { id: "cs_paga", status: "complete", url: null, subscription: "sub_1" },
      { id: "sub_1", status: "active" },
    );
    const r0 = repoFalso({ session_id: "cs_paga", session_url: "https://paga" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "ja_assinado" });
    expect(f.chamadas).toHaveLength(0);
  });

  it("sessão aberta sem link é incerta: não abre uma segunda", async () => {
    const f = stripeFalso([], {
      id: "cs_x",
      status: "open",
      url: null,
      metadata: { price_id: "price_1", userId: "user-1" },
    });
    const r0 = repoFalso({ session_id: "cs_x", session_url: "https://x" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "ambigua" });
    expect(f.chamadas).toHaveLength(0);
  });

  it("sessão gravada invisível na conta atual (troca de chave): não abre outra", async () => {
    const f = stripeFalso([], () => {
      throw Object.assign(new Error("No such session"), {
        type: "StripeInvalidRequestError",
        code: "resource_missing",
      });
    });
    const r0 = repoFalso({ session_id: "cs_sumiu", session_url: "https://sumiu" });
    const r = await criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, r0.repo);
    expect(r).toEqual({ tipo: "indisponivel" });
    expect(f.chamadas).toHaveLength(0);
    expect(r0.linha.rodada).toBe(1);
  });

  it("Stripe recusa o Pix: refaz só com cartão (o cartão nunca fica fora)", async () => {
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("invalid"), {
          type: "StripeInvalidRequestError",
          param: "payment_method_options[pix][mandate_options][payment_schedule]",
        });
      },
    ]);
    const r = await criarSessaoCartaoEPix(
      f.cliente,
      base as never,
      pix,
      intencao,
      repoFalso().repo,
    );
    expect(r.tipo).toBe("ok");
    expect(f.chamadas[1]?.params.payment_method_types).toEqual(["card"]);
    expect(f.chamadas[1]?.params.payment_method_options).toBeUndefined();
  });

  it("recusa que não é do Pix NÃO vira cartão silencioso: é erro", async () => {
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("No such price"), {
          type: "StripeInvalidRequestError",
          param: "line_items[0][price]",
        });
      },
    ]);
    await expect(
      criarSessaoCartaoEPix(f.cliente, base as never, pix, intencao, repoFalso().repo),
    ).rejects.toThrow("No such price");
    expect(f.chamadas).toHaveLength(1);
  });

  it("excesso de requisições (429) na criação pede nova tentativa", async () => {
    const f = stripeFalso([
      () => {
        throw Object.assign(new Error("rate"), { type: "StripeRateLimitError", statusCode: 429 });
      },
    ]);
    const r = await criarSessaoCartaoEPix(
      f.cliente,
      base as never,
      pix,
      intencao,
      repoFalso().repo,
    );
    expect(r).toEqual({ tipo: "tentar_de_novo" });
  });

  it("valor zero ou inválido não monta o Pix", () => {
    expect(() => opcoesCartaoEPix("annual", 0, "Pro")).toThrow("VALOR_DO_PLANO_INVALIDO");
  });
});

describe("falha antes de criar a sessão", () => {
  it("só indisponibilidade real libera a reserva", () => {
    expect(falhaAntesDaSessao(new Error("STRIPE_LIVE_API_KEY is not configured"))).toBe(
      "indisponivel",
    );
    expect(falhaAntesDaSessao({ type: "StripeConnectionError" })).toBe("indisponivel");
    // credencial recusada ao ler o preço: erro real, NÃO libera a reserva
    expect(falhaAntesDaSessao({ type: "StripeAuthenticationError" })).toBeNull();
    expect(falhaAntesDaSessao({ type: "StripePermissionError" })).toBeNull();
    expect(falhaAntesDaSessao({ type: "StripeRateLimitError" })).toBe("tentar_de_novo");
    expect(falhaAntesDaSessao(new TypeError("bug"))).toBeNull();
    expect(falhaAntesDaSessao({ type: "StripeInvalidRequestError" })).toBeNull();
  });
});

describe("só Stripe (decisão da dona, 2026-11-27)", () => {
  it("não existe mais seletor de meio nem criação de Pix pela Woovi", () => {
    // nem no lugar antigo, nem na pasta atual
    expect(existsSync("src/lib/billing/checkout-gateway.ts")).toBe(false);
    expect(existsSync("src/lib/financeiro/billing/checkout-gateway.ts")).toBe(false);
    expect(readFileSync("src/lib/financeiro/billing.server.ts", "utf8")).not.toMatch(
      /export async function createPixCharge|gatewayDoCheckout/,
    );
  });
  it("o checkout de cartão não depende do seletor e a Woovi não tem mais entrada", () => {
    expect(readFileSync("src/lib/financeiro/stripe-checkout.functions.ts", "utf8")).not.toContain(
      "gatewayDoCheckout",
    );
    expect(readFileSync("src/routes/checkout.tsx", "utf8")).not.toMatch(/woovi/i);
    expect(existsSync("src/lib/woovi-checkout.functions.ts")).toBe(false);
    expect(existsSync("src/routes/api/shops/$shopId/billing/woovi/charge.ts")).toBe(false);
  });
});

describe("sessão concluída devolvida pela chave", () => {
  const base = { mode: "subscription" as const, line_items: [] };
  const pix = opcoesCartaoEPix("monthly", 10990, "Pro");
  const intencao = {
    caminho: "app" as const,
    loja: "loja-1",
    usuario: "user-1",
    preco: "price_1",
    ambiente: "sandbox" as const,
  };
  function montar(sessao: Record<string, unknown>, assinatura?: Record<string, unknown>) {
    let rodada = 1;
    const repo = {
      reservar: async () => ({ id: "int-1", rodada, session_id: null, session_url: null }),
      novaRodada: async () => {
        rodada += 1;
        return { id: "int-1", rodada, session_id: null, session_url: null };
      },
      gravarSessao: async () => true,
      clienteDaPessoa: async () => null,
      reservarMeio: async () => true,
      liberarMeio: async () => {},
      tomarCriacao: async () => true,
      soltarCriacao: async () => {},
      avancarSemSessao: async () => {},
    };
    const cliente = {
      subscriptions: { retrieve: async () => assinatura, cancel: async () => ({}) },
      checkout: { sessions: { create: async () => sessao } },
    } as never;
    return { repo, cliente, rodada: () => rodada };
  }

  it("paga com assinatura incompleta (Pix no banco): aguarda, não avança a rodada", async () => {
    const m = montar(
      { id: "cs_1", status: "complete", url: null, subscription: "sub_1" },
      { id: "sub_1", status: "incomplete", created: Math.floor(Date.now() / 1000) - 7200 },
    );
    const r = await criarSessaoCartaoEPix(m.cliente, base as never, pix, intencao, m.repo);
    expect(r).toEqual({ tipo: "aguardando_pagamento" });
    expect(m.rodada()).toBe(1);
  });

  it("paga ainda sem assinatura ligada: aguarda", async () => {
    const m = montar({ id: "cs_1", status: "complete", url: null, subscription: null });
    const r = await criarSessaoCartaoEPix(m.cliente, base as never, pix, intencao, m.repo);
    expect(r).toEqual({ tipo: "aguardando_pagamento" });
  });
});
