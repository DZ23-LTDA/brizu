import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// banco falso: cada tabela devolve as linhas configuradas
type Linha = Record<string, unknown>;
const tabelas: Record<string, Linha[]> = {};
let erroInsert: { code: string } | null = null;
let aoInserir: (() => void) | null = null;
let reservaLivre = true;
let gravacaoAssinaturaFalha = false;
let pixCobre = false;
// trava de ativação por loja livre?
let travaLivre = true;
// a trava ainda é desta execução na hora de gravar?
let travaMantida = true;
// true: update grava de verdade nas linhas (como o banco real)
let updatesReais = false;
const atualizados: Linha[] = [];
const inseridos: Linha[] = [];
const rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];

function construtor(tabela: string) {
  let linhas = [...(tabelas[tabela] ?? [])];
  let resultado: { data: unknown; error: unknown } | null = null;
  let inserido: Linha | null = null;
  let patch: Linha | null = null;
  let limite = Infinity;
  const aplicar = () => {
    if (patch && updatesReais) for (const l of linhas) Object.assign(l, patch);
    patch = null;
    linhas = linhas.slice(0, limite);
  };
  const b: Record<string, unknown> = {};
  const enc = () => b;
  Object.assign(b, {
    select: enc,
    eq: (c: string, v: unknown) => {
      linhas = linhas.filter((l) => l[c] === v);
      return b;
    },
    in: (c: string, vs: unknown[]) => {
      linhas = linhas.filter((l) => vs.includes(l[c]));
      return b;
    },
    gt: (c: string, v: string) => {
      linhas = linhas.filter((l) => String(l[c]) > v);
      return b;
    },
    or: enc,
    neq: (c: string, v: unknown) => {
      linhas = linhas.filter((l) => l[c] !== v);
      return b;
    },
    gte: (c: string, v: string) => {
      linhas = linhas.filter((l) => String(l[c]) >= v);
      return b;
    },
    lte: (c: string, v: string) => {
      linhas = linhas.filter((l) => String(l[c]) <= v);
      return b;
    },
    is: (c: string, v: unknown) => {
      linhas = linhas.filter((l) => (l[c] ?? null) === v);
      return b;
    },
    order: enc,
    // como no banco: o limite vale depois de todos os filtros
    limit: (n: number) => {
      limite = n;
      return b;
    },
    update: (u: Linha) => {
      atualizados.push({ tabela, ...u });
      patch = u;
      return b;
    },
    insert: (l: Linha) => {
      inseridos.push({ tabela, ...l });
      aoInserir?.();
      if (!erroInsert) {
        (tabelas[tabela] ??= []).push({ ...l, created_at: new Date(0).toISOString() });
      }
      resultado = { data: null, error: erroInsert };
      inserido = erroInsert ? null : { ...l, id: l["id"] ?? "novo" };
      return b;
    },
    single: async () => {
      aplicar();
      return { data: linhas[0] ?? { id: "x", status: "pending" }, error: null };
    },
    maybeSingle: async () =>
      (aplicar(), inserido)
        ? { data: inserido, error: null }
        : { data: linhas[0] ?? null, error: null },
    then: (r: (v: unknown) => unknown) => {
      aplicar();
      return r(resultado ?? { data: linhas, error: null });
    },
  });
  return b;
}
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (t: string) => construtor(t),
    rpc: async (nome: string, args: Record<string, unknown>) => {
      rpcs.push({ nome, args });
      if (nome === "brizu_reservar_meio") return { data: reservaLivre, error: null };
      // correção 2c: o serviço único confere a dona (u é dona de L)
      if (nome === "is_shop_primary_owner") {
        return { data: args._user_id === "u" && args._shop_id === "L", error: null };
      }
      if (nome === "brizu_pix_cobre_hoje") return { data: pixCobre, error: null };
      if (nome === "brizu_tomar_ativacao_pix") return { data: travaLivre, error: null };
      if (nome === "brizu_renovar_ativacao_pix") return { data: travaMantida, error: null };
      if (nome === "brizu_gravar_estado_assinatura") {
        return gravacaoAssinaturaFalha
          ? { data: null, error: { message: "banco fora" } }
          : { data: [{ gravado: true, vencimento: null }], error: null };
      }
      return { data: null, error: null };
    },
  },
}));

const fetchOriginal = globalThis.fetch;
let chamadasWoovi = 0; // POST (cobrança nova)
let consultasWoovi = 0; // GET (reconciliação)
const getAtivo = () =>
  new Response(JSON.stringify({ charge: { status: "ACTIVE", brCode: "000201ativo" } }), {
    status: 200,
  });
const postOk = () =>
  new Response(
    JSON.stringify({ charge: { brCode: "000201novo", status: "ACTIVE", correlationID: "c" } }),
    { status: 200 },
  );
let respostaGet: () => Response = getAtivo;
let respostaPost: () => Response = postOk;
// DELETE (invalidar QR substituído)
let respostaDelete: () => Response = () => new Response("{}", { status: 200 });
let apagadosWoovi = 0;
beforeEach(() => {
  for (const k of Object.keys(tabelas)) delete tabelas[k];
  // barreira migrada há 30 dias (pagamentos dos testes são posteriores)
  tabelas["brizu_marcos"] = [
    { nome: "checkout_um_meio", em: new Date(Date.now() - 30 * 86_400_000).toISOString() },
  ];
  erroInsert = null;
  aoInserir = null;
  reservaLivre = true;
  gravacaoAssinaturaFalha = false;
  pixCobre = false;
  updatesReais = false;
  travaLivre = true;
  travaMantida = true;
  atualizados.length = 0;
  inseridos.length = 0;
  rpcs.length = 0;
  chamadasWoovi = 0;
  consultasWoovi = 0;
  respostaGet = getAtivo;
  respostaPost = postOk;
  respostaDelete = () => new Response("{}", { status: 200 });
  apagadosWoovi = 0;
  process.env["CHECKOUT_GATEWAY"] = "woovi";
  process.env["WOOVI_APP_ID"] = "app-teste";
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    if (init?.method === "POST") {
      chamadasWoovi++;
      return respostaPost();
    }
    if (init?.method === "DELETE") {
      apagadosWoovi++;
      return respostaDelete();
    }
    consultasWoovi++;
    return respostaGet();
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = fetchOriginal;
  delete process.env["CHECKOUT_GATEWAY"];
  delete process.env["WOOVI_APP_ID"];
});

const futuro = () => new Date(Date.now() + 3600_000).toISOString();
const antigo = () => new Date(Date.now() - 3 * 3600_000).toISOString();
// dentro do mês pago seja qual for o dia da rodada: data fixa venceu em 26/12/2026 e reprovou o teste
const PAGO_HA_10_DIAS = new Date(Date.now() - 10 * 86_400_000).toISOString();

describe("Woovi: barreira contra a Stripe e um Pix pendente por loja", () => {
  it("Woovi diz PAGO mas a gravação local falha: continua bloqueando, sem cobrança nova", async () => {
    respostaGet = () =>
      new Response(JSON.stringify({ charge: { status: "COMPLETED" } }), { status: 200 });
    gravacaoAssinaturaFalha = true;
    tabelas["pix_charges"] = [
      {
        id: "p0",
        shop_id: "L",
        status: "pending",
        plan_code: "premium_yearly",
        br_code: "000201velho",
        gateway_charge_id: "g0",
        expires_at: new Date(Date.now() - 20 * 60_000).toISOString(),
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    // QR aparentemente vencido sem confirmação: nem entrega o QR nem libera
    // a Stripe também fica fechada (erro = não abre sessão)
    await expect(lojaTemPixPagavel("L")).rejects.toThrow("PIX_STATUS_UNAVAILABLE");
    expect(chamadasWoovi).toBe(0);
  });

  it("webhook fora de ordem: Pix pago não volta para pendente nem vencido", async () => {
    tabelas["pix_charges"] = [
      {
        id: "p9",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c9",
        ativado_em: "2026-11-25T10:00:00Z",
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    expect(await applyWooviWebhook({ correlationID: "c9", status: "ACTIVE" })).toMatchObject({
      applied: false,
    });
    expect(await applyWooviWebhook({ correlationID: "c9", status: "EXPIRED" })).toMatchObject({
      applied: false,
      reason: "transicao_ignorada",
    });
    expect(atualizados).toHaveLength(0);
    expect(rpcs.some((c) => c.nome === "brizu_liberar_meio")).toBe(false);
  });

  it("Pix pago sem ativação (falhou antes): a próxima entrega ativa o plano", async () => {
    tabelas["pix_charges"] = [
      {
        id: "p8",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c8",
        paid_at: PAGO_HA_10_DIAS,
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    const r = await applyWooviWebhook({ correlationID: "c8", status: "COMPLETED" });
    expect(r).toMatchObject({ applied: true, reason: "ativacao_retomada" });
    const gravacao = rpcs.find((c) => c.nome === "brizu_gravar_estado_assinatura");
    // vencimento a partir do pagamento (paid_at), não de "agora": repetir dá o mesmo valor
    expect(gravacao?.args["_fim_periodo"]).toBe(
      new Date(Date.parse(PAGO_HA_10_DIAS) + 31 * 86_400_000).toISOString(),
    );
    expect(atualizados.some((u) => "ativado_em" in u)).toBe(true);
    // a reserva do meio presa a este Pix é liberada junto
    const libera = rpcs.find((c) => c.nome === "brizu_liberar_meio");
    expect(libera?.args).toMatchObject({ _shop_id: "L", _dono: "p8" });
  });

  it("Pix pago com plan_code inválido: fila manual explícita, sem conceder nada", async () => {
    tabelas["pix_charges"] = [
      {
        id: "p9",
        shop_id: "L",
        status: "paid",
        plan_code: "plano_que_nao_existe",
        correlation_id: "c9",
        paid_at: "2026-11-25T10:00:00Z",
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c9", status: "COMPLETED" });
    // nada concedido, e a loja não fica bloqueada para sempre: fila manual explícita
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "plano_invalido_manual",
    });
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
  });

  it("Pix pago há muito tempo (vencimento já passou): marca, mas não reativa o plano", async () => {
    tabelas["pix_charges"] = [
      {
        id: "p10",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c10",
        paid_at: "2025-01-10T10:00:00Z",
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c10", status: "COMPLETED" });
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
    // marcado com evidência: fila de tratamento manual
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "vencido_manual",
    });
  });

  it("Pix antigo retomado depois de outra renovação: não empilha mês grátis", async () => {
    // a loja já renovou (por outro Pix) até daqui a 25 dias; este Pix é de 40
    // dias atrás e nunca foi marcado (anterior à marca de ativação)
    tabelas["shops"] = [
      {
        id: "L",
        plan_status: "active",
        plan_origem: "woovi",
        plan_expires_at: new Date(Date.now() + 25 * 86_400_000).toISOString(),
      },
    ];
    tabelas["pix_charges"] = [
      {
        id: "p12",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c12",
        paid_at: new Date(Date.now() - 40 * 86_400_000).toISOString(),
        ativado_em: null,
        ativa_ate: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c12", status: "COMPLETED" });
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "ja_coberto",
    });
  });

  it("renovação antecipada (plano vence em 3 dias): soma ao vencimento atual", async () => {
    const vence = Date.now() + 3 * 86_400_000;
    tabelas["shops"] = [
      {
        id: "L",
        plan_status: "active",
        plan_origem: "woovi",
        plan_expires_at: new Date(vence).toISOString(),
      },
    ];
    tabelas["pix_charges"] = [
      {
        id: "p13",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c13",
        paid_at: new Date().toISOString(),
        ativado_em: null,
        ativa_ate: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c13", status: "COMPLETED" });
    const gravacao = rpcs.find((c) => c.nome === "brizu_gravar_estado_assinatura");
    const fim = Date.parse(String(gravacao?.args["_fim_periodo"]));
    expect(Math.abs(fim - (vence + 31 * 86_400_000))).toBeLessThan(60_000);
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "aplicado",
    });
  });

  it("conferência acha o Pix PAGO e a ativação falha: Stripe e Woovi seguem bloqueados", async () => {
    updatesReais = true;
    gravacaoAssinaturaFalha = true;
    respostaGet = () =>
      new Response(JSON.stringify({ charge: { status: "COMPLETED" } }), { status: 200 });
    tabelas["pix_charges"] = [
      {
        id: "p14",
        shop_id: "L",
        status: "pending",
        plan_code: "pro_monthly",
        correlation_id: "c14",
        br_code: "000201velho",
        expires_at: antigo(),
        created_at: antigo(),
        ativado_em: null,
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    expect(await lojaTemPixPagavel("L")).toBe(true); // a Stripe fica fechada
    expect(tabelas["pix_charges"]?.[0]?.["status"]).toBe("paid");
    expect(chamadasWoovi).toBe(0); // nenhum QR novo
  });

  it("QR substituído ainda não invalidado na Woovi: nem QR novo nem Stripe", async () => {
    respostaDelete = () => new Response(JSON.stringify({ error: "x" }), { status: 500 });
    respostaGet = () => new Response("erro", { status: 503 });
    tabelas["pix_charges"] = [
      {
        id: "p20",
        shop_id: "L",
        status: "cancelled",
        plan_code: "pro_monthly",
        correlation_id: "c20",
        invalidar_na_woovi: true,
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    expect(await lojaTemPixPagavel("L")).toBe(true);
    expect(chamadasWoovi).toBe(0);
    expect(inseridos).toHaveLength(0);
  });

  it("mais de 50 QRs marcados: zero só quando não sobra nenhum fora do lote", async () => {
    // a Woovi apaga, mas a gravação local não acontece neste banco falso: o
    // lote de 50 sai "resolvido" e ainda há marcados — tem de seguir bloqueando
    tabelas["pix_charges"] = Array.from({ length: 60 }, (_, k) => ({
      id: `m${k}`,
      shop_id: "L",
      status: "cancelled",
      plan_code: "pro_monthly",
      correlation_id: `cm${k}`,
      invalidar_na_woovi: true,
    }));
    const { invalidarQrsSubstituidos } = await import("@/lib/financeiro/billing.server");
    expect(await invalidarQrsSubstituidos("L")).toBeGreaterThan(0);
    // no checkout de uma loja o lote é curto (5): o resto fica para a varredura
    expect(apagadosWoovi).toBe(5);
  });

  it("QR substituído apagado na Woovi: desmarca e o checkout segue", async () => {
    updatesReais = true;
    respostaGet = getAtivo;
    tabelas["pix_charges"] = [
      {
        id: "p21",
        shop_id: "L",
        status: "cancelled",
        plan_code: "pro_monthly",
        correlation_id: "c21",
        invalidar_na_woovi: true,
      },
    ];
    const { invalidarQrsSubstituidos } = await import("@/lib/financeiro/billing.server");
    expect(await invalidarQrsSubstituidos("L")).toBe(0);
    expect(apagadosWoovi).toBe(1);
    expect(tabelas["pix_charges"]?.[0]?.["invalidar_na_woovi"]).toBe(false);
  });

  it("QR substituído que já tinha sido PAGO: registra o pagamento (não some)", async () => {
    updatesReais = true;
    respostaDelete = () => new Response(JSON.stringify({ error: "paga" }), { status: 400 });
    respostaGet = () =>
      new Response(JSON.stringify({ charge: { status: "COMPLETED" } }), { status: 200 });
    tabelas["pix_charges"] = [
      {
        id: "p22",
        shop_id: "L",
        status: "cancelled",
        plan_code: "pro_monthly",
        correlation_id: "c22",
        invalidar_na_woovi: true,
        ativado_em: null,
      },
    ];
    const { invalidarQrsSubstituidos } = await import("@/lib/financeiro/billing.server");
    expect(await invalidarQrsSubstituidos("L")).toBe(0);
    expect(tabelas["pix_charges"]?.[0]?.["status"]).toBe("paid");
    expect(tabelas["pix_charges"]?.[0]?.["invalidar_na_woovi"]).toBe(false);
  });

  it("outra ativação da mesma loja em andamento: não aplica nem marca (refaz depois)", async () => {
    travaLivre = false;
    tabelas["pix_charges"] = [
      {
        id: "p30",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c30",
        paid_at: new Date().toISOString(),
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await expect(applyWooviWebhook({ correlationID: "c30", status: "COMPLETED" })).rejects.toThrow(
      "PIX_ATIVACAO_EM_ANDAMENTO",
    );
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
    expect(atualizados.some((u) => "ativado_em" in u)).toBe(false);
  });

  it("ativação sempre solta a trava da loja (mesmo quando falha)", async () => {
    gravacaoAssinaturaFalha = true;
    tabelas["pix_charges"] = [
      {
        id: "p31",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c31",
        paid_at: new Date().toISOString(),
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await expect(
      applyWooviWebhook({ correlationID: "c31", status: "COMPLETED" }),
    ).rejects.toThrow();
    const tomou = rpcs.find((c) => c.nome === "brizu_tomar_ativacao_pix");
    const soltou = rpcs.find((c) => c.nome === "brizu_soltar_ativacao_pix");
    expect(soltou?.args["_dono"]).toBe(tomou?.args["_dono"]);
  });

  it("trava de ativação perdida antes de gravar: não grava o plano nem marca", async () => {
    travaMantida = false;
    tabelas["pix_charges"] = [
      {
        id: "p40",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c40",
        paid_at: new Date().toISOString(),
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await expect(applyWooviWebhook({ correlationID: "c40", status: "COMPLETED" })).rejects.toThrow(
      "PIX_ATIVACAO_EM_ANDAMENTO",
    );
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
    expect(atualizados.some((u) => "ativado_em" in u)).toBe(false);
  });

  it("webhook atrasado: o pagamento vale na data da Woovi (paidAt), não na do processamento", async () => {
    const pagoEm = new Date(Date.now() - 3 * 86_400_000).toISOString();
    tabelas["pix_charges"] = [
      {
        id: "p41",
        shop_id: "L",
        status: "pending",
        plan_code: "pro_monthly",
        correlation_id: "c41",
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c41", status: "COMPLETED", paidAt: pagoEm });
    expect(atualizados.find((u) => u["status"] === "paid")?.["paid_at"]).toBe(pagoEm);
  });

  it("Pix pago com o plano coberto pela Stripe: fila de estorno (não 'ok' silencioso)", async () => {
    tabelas["shops"] = [
      {
        id: "L",
        plan_status: "active",
        plan_origem: "stripe",
        plan_expires_at: new Date(Date.now() + 200 * 86_400_000).toISOString(),
      },
    ];
    tabelas["pix_charges"] = [
      {
        id: "p42",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c42",
        paid_at: new Date().toISOString(),
        paid_at_confirmado: true,
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c42", status: "COMPLETED" });
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "duplicado_manual",
    });
  });

  it("plano coberto pela Stripe e data do Pix só provisória: conferir (nem estorno nem ok)", async () => {
    tabelas["shops"] = [
      {
        id: "L",
        plan_status: "active",
        plan_origem: "stripe",
        plan_expires_at: new Date(Date.now() + 200 * 86_400_000).toISOString(),
      },
    ];
    tabelas["pix_charges"] = [
      {
        id: "p44",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c44",
        paid_at: new Date().toISOString(),
        paid_at_confirmado: false,
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c44", status: "COMPLETED" });
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "conferir_manual",
    });
  });

  it("QR substituído que a Woovi diz PAGO: registra antes de qualquer DELETE", async () => {
    updatesReais = true;
    respostaGet = () =>
      new Response(JSON.stringify({ charge: { status: "COMPLETED" } }), { status: 200 });
    tabelas["pix_charges"] = [
      {
        id: "p43",
        shop_id: "L",
        status: "cancelled",
        plan_code: "pro_monthly",
        correlation_id: "c43",
        invalidar_na_woovi: true,
        ativado_em: null,
      },
    ];
    const { invalidarQrsSubstituidos } = await import("@/lib/financeiro/billing.server");
    expect(await invalidarQrsSubstituidos("L")).toBe(0);
    expect(apagadosWoovi).toBe(0);
    expect(tabelas["pix_charges"]?.[0]?.["status"]).toBe("paid");
  });

  it("data provisória do pagamento é trocada pela da Woovi antes da ativação", async () => {
    updatesReais = true;
    gravacaoAssinaturaFalha = true; // a 1ª ativação falha: ainda não ativado
    const real = new Date(Date.now() - 2 * 86_400_000).toISOString();
    tabelas["pix_charges"] = [
      {
        id: "p50",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c50",
        paid_at: new Date().toISOString(),
        paid_at_confirmado: false,
        ativado_em: null,
        ativa_ate: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await expect(
      applyWooviWebhook({ correlationID: "c50", status: "COMPLETED", paidAt: real }),
    ).rejects.toThrow();
    expect(tabelas["pix_charges"]?.[0]).toMatchObject({ paid_at: real, paid_at_confirmado: true });
  });

  it("'conferir' por data incerta se resolve quando a data real chega (pelo marco)", async () => {
    updatesReais = true;
    const real = new Date(Date.now() - 40 * 86_400_000).toISOString(); // antes do marco
    tabelas["pix_charges"] = [
      {
        id: "p70",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c70",
        paid_at: new Date().toISOString(),
        paid_at_confirmado: false,
        ativado_em: new Date().toISOString(),
        ativacao_resultado: "conferir_manual",
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c70", status: "COMPLETED", paidAt: real });
    expect(tabelas["pix_charges"]?.[0]).toMatchObject({
      paid_at: real,
      paid_at_confirmado: true,
      ativacao_resultado: "ja_coberto",
    });
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
  });

  it("dois Pix pagos para o mesmo período: o segundo vira fila de estorno", async () => {
    const agora = Date.now();
    tabelas["shops"] = [
      {
        id: "L",
        plan_status: "active",
        plan_origem: "woovi",
        // o primeiro Pix (1 h antes) aplicou: vence 31 dias depois DELE
        plan_expires_at: new Date(agora - 3600_000 + 31 * 86_400_000).toISOString(),
      },
    ];
    tabelas["pix_charges"] = [
      {
        id: "p23",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        paid_at: new Date(agora - 3600_000).toISOString(),
        ativado_em: new Date(agora - 3600_000).toISOString(),
        ativacao_resultado: "aplicado",
      },
      {
        id: "p24",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c24",
        paid_at: new Date(agora).toISOString(),
        ativado_em: null,
        ativa_ate: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c24", status: "COMPLETED" });
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "duplicado_manual",
    });
  });

  it("varredura: pendência antiga que a Woovi não conhece (404) é encerrada e libera o meio", async () => {
    respostaGet = () => new Response("{}", { status: 404 });
    tabelas["pix_charges"] = [
      {
        id: "p15",
        shop_id: "L",
        status: "pending",
        plan_code: "pro_monthly",
        correlation_id: "c15",
        br_code: "000201velho",
        created_at: new Date(Date.now() - 10 * 86_400_000).toISOString(),
      },
    ];
    const { reconcilePendingPixCharges } = await import("@/lib/financeiro/billing.server");
    const r = await reconcilePendingPixCharges();
    expect(r).toMatchObject({ checked: 1, updated: 1, failed: 0 });
    expect(atualizados.some((u) => u["status"] === "cancelled")).toBe(true);
    expect(rpcs.find((c) => c.nome === "brizu_liberar_meio")?.args).toMatchObject({
      _shop_id: "L",
      _dono: "p15",
    });
  });

  it("plano da Stripe que já vai além: a ativação do Pix não o encurta", async () => {
    tabelas["shops"] = [
      {
        id: "L",
        plan_status: "active",
        plan_origem: "stripe",
        plan_expires_at: new Date(Date.now() + 300 * 86_400_000).toISOString(),
      },
    ];
    tabelas["pix_charges"] = [
      {
        id: "p11",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        correlation_id: "c11",
        paid_at: new Date(Date.now() - 86_400_000).toISOString(),
        ativado_em: null,
      },
    ];
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "c11", status: "COMPLETED" });
    expect(rpcs.some((c) => c.nome === "brizu_gravar_estado_assinatura")).toBe(false);
    expect(atualizados.some((u) => "ativado_em" in u)).toBe(true);
  });

  it("Pix PAGO com ativação falhando: Stripe e Woovi seguem bloqueados", async () => {
    gravacaoAssinaturaFalha = true;
    tabelas["pix_charges"] = [
      {
        id: "p7",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        paid_at: PAGO_HA_10_DIAS,
        ativado_em: null,
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    expect(await lojaTemPixPagavel("L")).toBe(true); // a Stripe fica fechada
    expect(chamadasWoovi).toBe(0); // nenhuma cobrança nova
    expect(inseridos).toHaveLength(0);
  });

  it("Pix PAGO sem ativação e a ativação dá certo agora: libera (o plano já reflete)", async () => {
    tabelas["pix_charges"] = [
      {
        id: "p6",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        paid_at: PAGO_HA_10_DIAS,
        ativado_em: null,
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    expect(await lojaTemPixPagavel("L")).toBe(false);
    // ativou mesmo, e não caiu na fila manual por período encerrado
    expect(atualizados.find((u) => "ativado_em" in u)).toMatchObject({
      ativacao_resultado: "aplicado",
    });
  });

  it("marca de ativação não confirmada: segue bloqueando (não libera outro Pix)", async () => {
    tabelas["pix_charges"] = [
      {
        id: "p5",
        shop_id: "L",
        status: "paid",
        plan_code: "pro_monthly",
        paid_at: PAGO_HA_10_DIAS,
        ativado_em: null,
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    // a gravação do plano falha: a ativação não chega à marca e lança
    gravacaoAssinaturaFalha = true;
    expect(await lojaTemPixPagavel("L")).toBe(true);
    expect(chamadasWoovi).toBe(0);
  });

  it("registro sem QR e a Woovi responde 404: encerra e libera o meio", async () => {
    respostaGet = () => new Response("{}", { status: 404 });
    tabelas["pix_charges"] = [
      {
        id: "p0",
        shop_id: "L",
        status: "pending",
        plan_code: "pro_monthly",
        br_code: null,
        correlation_id: "dz23-L-pro_monthly-k0",
        created_at: antigo(),
        expires_at: futuro(),
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    await lojaTemPixPagavel("L").catch(() => null);
    expect(consultasWoovi).toBe(1);
    expect(atualizados[0]).toMatchObject({ status: "cancelled" });
    expect(rpcs.some((c) => c.nome === "brizu_liberar_meio" && c.args["_dono"] === "p0")).toBe(
      true,
    );
  });
});

describe("Stripe: não abre com Pix Woovi pendente (troca de meio)", () => {
  it("API REST: Pix pendente e pagável → aguardando pagamento", async () => {
    process.env["CHECKOUT_GATEWAY"] = "stripe";
    tabelas["pix_charges"] = [
      { id: "p1", shop_id: "L", status: "pending", br_code: "000201x", expires_at: futuro() },
    ];
    const { createStripeCheckout } = await import("@/lib/financeiro/billing.server");
    await expect(createStripeCheckout("L", "pro_monthly", "u")).rejects.toThrow(
      "CHECKOUT_AGUARDANDO_PAGAMENTO",
    );
  });

  it("checagem da Stripe enxerga o Pix pendente (e o que está em criação)", async () => {
    tabelas["pix_charges"] = [
      {
        id: "p1",
        shop_id: "L",
        status: "pending",
        br_code: null,
        created_at: new Date().toISOString(),
      },
    ];
    const { lojaTemPixPagavel } = await import("@/lib/financeiro/billing.server");
    expect(await lojaTemPixPagavel("L")).toBe(true);
    expect(await lojaTemPixPagavel("OUTRA")).toBe(false);
  });
});
