import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// A2 (G0 da J6), fatia 2: o contrato da Stripe simulada do e2e
// (scripts/e2e/stripe-simulada.mjs), conferido com o SDK da Stripe do projeto,
// configurado como o createStripeClient o configura com a válvula.

const CHAVE = `sk_test_e2e${"ab12".repeat(8)}`;
const RAIZ = join(__dirname, "..", "..");
let pasta = "";
let processo: ChildProcess | null = null;
let porta = 0;
let enderecoDeEscuta = "";

const ESTADO = {
  payment_intents: {
    // só do teste do saldo (sem refund no estado): o teste não depende dos outros
    pi_saldo: {
      id: "pi_saldo",
      object: "payment_intent",
      amount: 5000,
      currency: "brl",
      latest_charge: "ch_saldo",
      metadata: {},
    },
    pi_e2e_1: {
      id: "pi_e2e_1",
      object: "payment_intent",
      amount: 5000,
      currency: "brl",
      latest_charge: "ch_e2e_1",
      metadata: { brizu_pagamento: "e3800000-0000-4000-8000-0000000000c1" },
    },
  },
  charges: {
    ch_saldo: { id: "ch_saldo", object: "charge", payment_method_details: { type: "card" } },
    ch_e2e_1: { id: "ch_e2e_1", object: "charge", payment_method_details: { type: "card" } },
  },
  refunds: {
    re_e2e_1: { id: "re_e2e_1", object: "refund", charge: "ch_e2e_1", amount: 5000 },
    re_e2e_2: { id: "re_e2e_2", object: "refund", charge: "ch_outro", amount: 100 },
    re_pag_1: { id: "re_pag_1", object: "refund", charge: "ch_paginas", amount: 1, created: 1 },
    re_pag_2: { id: "re_pag_2", object: "refund", charge: "ch_paginas", amount: 2, created: 2 },
    re_pag_3: { id: "re_pag_3", object: "refund", charge: "ch_paginas", amount: 3, created: 3 },
  },
};

const log = () =>
  readFileSync(join(pasta, "log.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map(
      (l) =>
        JSON.parse(l) as { metodo: string; caminho: string; status: number; idempotencia: boolean },
    );

const cliente = (chave = CHAVE) =>
  new Stripe(chave, {
    apiVersion: "2026-03-25.dahlia",
    host: "127.0.0.1",
    port: porta,
    protocol: "http",
    maxNetworkRetries: 0,
    telemetry: false,
  });

beforeAll(async () => {
  pasta = mkdtempSync(join(tmpdir(), "stripe-simulada-"));
  writeFileSync(join(pasta, "estado.json"), JSON.stringify(ESTADO));
  writeFileSync(join(pasta, "log.jsonl"), "");
  processo = spawn(process.execPath, [join(RAIZ, "scripts", "e2e", "stripe-simulada.mjs")], {
    env: {
      PATH: process.env.PATH,
      STRIPE_SIMULADA_CHAVE: CHAVE,
      STRIPE_SIMULADA_ESTADO: join(pasta, "estado.json"),
      STRIPE_SIMULADA_LOG: join(pasta, "log.jsonl"),
      STRIPE_SIMULADA_PORTA: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  porta = await new Promise<number>((ok, falha) => {
    const relogio = setTimeout(() => {
      // mata o filho e espera ele sair antes de falhar: nada fica órfão
      processo!.once("exit", () => falha(new Error("a simulada não subiu em 10 s")));
      processo!.kill();
    }, 10_000);
    let saida = "";
    processo!.stdout!.on("data", (b: Buffer) => {
      // acumula: a linha do anúncio pode chegar em mais de um pedaço
      saida += b.toString();
      const m = saida.match(/em (\S+) na porta (\d+)/);
      if (m) {
        clearTimeout(relogio);
        enderecoDeEscuta = m[1]!;
        ok(Number(m[2]));
      }
    });
    processo!.once("exit", (c) => {
      clearTimeout(relogio);
      falha(new Error(`a simulada saiu com ${c}`));
    });
  });
}, 20_000);

afterAll(async () => {
  // espera o filho sair antes de apagar a pasta (o Windows prende arquivo aberto)
  if (processo && processo.exitCode === null) {
    const saiu = new Promise((ok) => processo!.once("exit", ok));
    processo.kill();
    await saiu;
  }
  if (pasta) rmSync(pasta, { recursive: true, force: true });
});

describe("Stripe simulada: o contrato mínimo do webhook", () => {
  it("paymentIntents.retrieve com expand de latest_charge devolve o PI e o charge", async () => {
    const pi = await cliente().paymentIntents.retrieve("pi_e2e_1", {
      expand: ["latest_charge"],
    });
    expect(pi.amount).toBe(5000);
    expect(pi.metadata.brizu_pagamento).toBe("e3800000-0000-4000-8000-0000000000c1");
    expect((pi.latest_charge as Stripe.Charge).payment_method_details?.type).toBe("card");
  });

  it("refunds.retrieve e a lista de refunds por charge (paginação do SDK termina)", async () => {
    const r = await cliente().refunds.retrieve("re_e2e_1");
    expect(r.amount).toBe(5000);
    const ids: string[] = [];
    for await (const x of cliente().refunds.list({ charge: "ch_e2e_1", limit: 100 }))
      ids.push(x.id);
    expect(ids).toEqual(["re_e2e_1"]);
  });

  it("a lista pagina como a da Stripe: o SDK busca as páginas seguintes (limit 2, 3 refunds)", async () => {
    const antes = log().filter((l) => l.caminho === "/v1/refunds" && l.status === 200).length;
    const ids: string[] = [];
    for await (const x of cliente().refunds.list({ charge: "ch_paginas", limit: 2 }))
      ids.push(x.id);
    // do mais novo para o mais antigo, como a Stripe
    expect(ids).toEqual(["re_pag_3", "re_pag_2", "re_pag_1"]);
    // só as páginas DESTA listagem: 3 refunds com limit 2 pedem exatamente 2 páginas
    const depois = log().filter((l) => l.caminho === "/v1/refunds" && l.status === 200).length;
    expect(depois - antes).toBe(2);
  });

  it("objeto que não está no estado: 404 no formato da Stripe (resource_missing)", async () => {
    await expect(cliente().paymentIntents.retrieve("pi_nao_existe")).rejects.toMatchObject({
      code: "resource_missing",
      statusCode: 404,
    });
  });

  it("id que é chave do protótipo (__proto__, constructor): 404, nunca um objeto herdado", async () => {
    for (const id of ["__proto__", "constructor", "toString"]) {
      await expect(cliente().refunds.retrieve(id)).rejects.toMatchObject({ statusCode: 404 });
    }
  });

  it("PaymentIntent sem charge (latest_charge null) com expand: 200 com null, como a Stripe", async () => {
    const estado = JSON.parse(readFileSync(join(pasta, "estado.json"), "utf8"));
    estado.payment_intents.pi_sem_cobranca = {
      ...ESTADO.payment_intents.pi_e2e_1,
      id: "pi_sem_cobranca",
      latest_charge: null,
    };
    writeFileSync(join(pasta, "estado.json"), JSON.stringify(estado));
    try {
      const pi = await cliente().paymentIntents.retrieve("pi_sem_cobranca", {
        expand: ["latest_charge"],
      });
      expect(pi.latest_charge).toBeNull();
    } finally {
      writeFileSync(join(pasta, "estado.json"), JSON.stringify(ESTADO));
    }
  });

  it("expand de um charge que não está no estado: erro, nunca 200 com latest_charge em texto", async () => {
    const estado = JSON.parse(readFileSync(join(pasta, "estado.json"), "utf8"));
    estado.payment_intents.pi_sem_charge = {
      ...ESTADO.payment_intents.pi_e2e_1,
      id: "pi_sem_charge",
      latest_charge: "ch_ausente",
    };
    writeFileSync(join(pasta, "estado.json"), JSON.stringify(estado));
    try {
      await expect(
        cliente().paymentIntents.retrieve("pi_sem_charge", { expand: ["latest_charge"] }),
      ).rejects.toMatchObject({ statusCode: 500 });
    } finally {
      writeFileSync(join(pasta, "estado.json"), JSON.stringify(ESTADO));
    }
  });

  it("estado ilegível: /health 503, pedido autenticado 500 e no registro", async () => {
    writeFileSync(join(pasta, "estado.json"), "{ isto não é json");
    try {
      const saude = await fetch(`http://127.0.0.1:${porta}/health`);
      expect(saude.status).toBe(503);
      await expect(cliente().refunds.retrieve("re_e2e_1")).rejects.toMatchObject({
        statusCode: 500,
      });
      expect(log().some((l) => l.caminho === "/v1/refunds/re_e2e_1" && l.status === 500)).toBe(
        true,
      );
    } finally {
      writeFileSync(join(pasta, "estado.json"), JSON.stringify(ESTADO));
    }
    expect((await fetch(`http://127.0.0.1:${porta}/health`)).status).toBe(200);
  });

  it("chave errada: 401, sem responder o objeto", async () => {
    await expect(
      cliente(`sk_test_e2e${"ff00".repeat(8)}`).paymentIntents.retrieve("pi_e2e_1"),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("rota fora do contrato (ex.: criar cliente): 404, e fica no registro", async () => {
    await expect(cliente().customers.create({ name: "x" })).rejects.toMatchObject({
      statusCode: 404,
    });
    const fora = log().filter((l) => l.status === 404 && l.metodo === "POST");
    expect(fora.map((l) => l.caminho)).toContain("/v1/customers");
  });

  it("POST de refund sem Idempotency-Key: 400 (prova que o produto manda a chave)", async () => {
    await expect(
      cliente().refunds.create({ payment_intent: "pi_e2e_1", amount: 100 }),
    ).rejects.toMatchObject({ statusCode: 400, code: "idempotency_key_required" });
  });

  it("POST de refund com a chave: cria, a mesma chave devolve o mesmo, e a lista por PaymentIntent o mostra", async () => {
    const pedido = {
      payment_intent: "pi_e2e_1",
      amount: 1000,
      reverse_transfer: true,
      refund_application_fee: true,
      metadata: { brizu_estorno: "reserva-1", brizu_pagamento: "pagamento-1" },
    };
    const r1 = await cliente().refunds.create(pedido, { idempotencyKey: "dz23_estorno_reserva-1" });
    expect(r1).toMatchObject({
      amount: 1000,
      status: "succeeded",
      charge: "ch_e2e_1",
      payment_intent: "pi_e2e_1",
      metadata: { brizu_estorno: "reserva-1", brizu_pagamento: "pagamento-1" },
    });
    const r2 = await cliente().refunds.create(pedido, { idempotencyKey: "dz23_estorno_reserva-1" });
    expect(r2.id).toBe(r1.id);
    const doPi: string[] = [];
    for await (const x of cliente().refunds.list({ payment_intent: "pi_e2e_1", limit: 100 })) {
      doPi.push(x.id);
    }
    expect(doPi.filter((id) => id === r1.id)).toHaveLength(1);
    expect((await cliente().refunds.retrieve(r1.id)).id).toBe(r1.id);
    const posts = log().filter((l) => l.metodo === "POST" && l.caminho === "/v1/refunds");
    expect(posts.filter((l) => l.status === 200).every((l) => l.idempotencia)).toBe(true);
  });

  it("POST de refund acima do saldo: 400 (amount_too_large; sem saldo, charge_already_refunded)", async () => {
    // pi_saldo (5000), só deste teste: devolve 1000, recusa 5000 (saldo 4000), devolve
    // o resto e não sobra saldo nenhum
    await cliente().refunds.create(
      { payment_intent: "pi_saldo", amount: 1000 },
      { idempotencyKey: "dz23_estorno_saldo-1" },
    );
    await expect(
      cliente().refunds.create(
        { payment_intent: "pi_saldo", amount: 5000 },
        { idempotencyKey: "dz23_estorno_saldo-2" },
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: "amount_too_large" });
    await cliente().refunds.create(
      { payment_intent: "pi_saldo", amount: 4000 },
      { idempotencyKey: "dz23_estorno_saldo-3" },
    );
    await expect(
      cliente().refunds.create(
        { payment_intent: "pi_saldo", amount: 1 },
        { idempotencyKey: "dz23_estorno_saldo-4" },
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: "charge_already_refunded" });
  });

  it("POST de refund com valor que não é inteiro: 400 parameter_invalid_integer (não o de saldo)", async () => {
    await expect(
      cliente().refunds.create(
        { payment_intent: "pi_e2e_1", amount: 10.5 },
        { idempotencyKey: "dz23_estorno_decimal" },
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: "parameter_invalid_integer" });
  });

  it("a mesma Idempotency-Key com outros parâmetros: 400 idempotency_error (como a Stripe)", async () => {
    const r = await cliente()
      .refunds.create(
        { payment_intent: "pi_saldo_2", amount: 100 },
        { idempotencyKey: "dz23_estorno_conflito" },
      )
      .catch((e: { statusCode?: number }) => e);
    // pi_saldo_2 não existe: a primeira chamada falha e não guarda a chave
    expect((r as { statusCode?: number }).statusCode).toBe(400);
    const ok = await cliente().refunds.create(
      { payment_intent: "pi_e2e_1", amount: 100 },
      { idempotencyKey: "dz23_estorno_conflito" },
    );
    expect(ok.amount).toBe(100);
    await expect(
      cliente().refunds.create(
        { payment_intent: "pi_e2e_1", amount: 200 },
        { idempotencyKey: "dz23_estorno_conflito" },
      ),
    ).rejects.toMatchObject({ statusCode: 400, type: "StripeIdempotencyError" });
  });

  it("forcar_post_refunds 'recusar': 400 invalid_request_error e nada criado", async () => {
    const listar = async () => {
      const ids: string[] = [];
      for await (const x of cliente().refunds.list({ payment_intent: "pi_e2e_1", limit: 100 })) {
        ids.push(x.id);
      }
      return ids;
    };
    const antes = await listar();
    writeFileSync(
      join(pasta, "estado.json"),
      JSON.stringify({ ...ESTADO, forcar_post_refunds: "recusar" }),
    );
    try {
      await expect(
        cliente().refunds.create(
          { payment_intent: "pi_e2e_1", amount: 1 },
          { idempotencyKey: "dz23_estorno_recusa" },
        ),
      ).rejects.toMatchObject({ statusCode: 400, type: "StripeInvalidRequestError" });
    } finally {
      writeFileSync(join(pasta, "estado.json"), JSON.stringify(ESTADO));
    }
    // nenhum refund novo no PaymentIntent
    expect(await listar()).toEqual(antes);
  });

  it("forcar_post_refunds 'criar_e_falhar': o 1º POST cria e dá 500; o mesmo pedido devolve o mesmo refund", async () => {
    const pi = {
      id: "pi_incerto",
      object: "payment_intent",
      amount: 3000,
      currency: "brl",
      latest_charge: "ch_incerto",
      metadata: {},
    };
    const base = {
      ...ESTADO,
      payment_intents: { ...ESTADO.payment_intents, pi_incerto: pi },
      charges: { ...ESTADO.charges, ch_incerto: { id: "ch_incerto", object: "charge" } },
    };
    writeFileSync(
      join(pasta, "estado.json"),
      JSON.stringify({ ...base, forcar_post_refunds: "criar_e_falhar" }),
    );
    const pedido = { payment_intent: "pi_incerto", amount: 3000 };
    try {
      await expect(
        cliente().refunds.create(pedido, { idempotencyKey: "dz23_estorno_incerto" }),
      ).rejects.toMatchObject({ statusCode: 500 });
      // criado mesmo assim: a lista por PaymentIntent mostra um só
      const antes: string[] = [];
      for await (const x of cliente().refunds.list({ payment_intent: "pi_incerto", limit: 100 })) {
        antes.push(x.id);
      }
      expect(antes).toHaveLength(1);
      // o mesmo pedido (mesma chave): o mesmo refund, 200, sem criar outro
      const r = await cliente().refunds.create(pedido, { idempotencyKey: "dz23_estorno_incerto" });
      expect(r.id).toBe(antes[0]);
      const depois: string[] = [];
      for await (const x of cliente().refunds.list({ payment_intent: "pi_incerto", limit: 100 })) {
        depois.push(x.id);
      }
      expect(depois).toEqual(antes);
    } finally {
      writeFileSync(join(pasta, "estado.json"), JSON.stringify(ESTADO));
    }
  });

  it("contestações: a lista (vazia quando o estado não tem nenhuma) e uma pelo id", async () => {
    const ids = async () => {
      const vistas: string[] = [];
      for await (const d of cliente().disputes.list({ created: { gte: 10 }, limit: 100 }))
        vistas.push(d.id);
      return vistas;
    };
    expect(await ids()).toEqual([]);
    try {
      writeFileSync(
        join(pasta, "estado.json"),
        JSON.stringify({
          ...ESTADO,
          disputes: {
            dp_antiga: { id: "dp_antiga", object: "dispute", created: 9 },
            dp_nova: { id: "dp_nova", object: "dispute", created: 11, status: "needs_response" },
          },
        }),
      );
      expect(await ids()).toEqual(["dp_nova"]);
      expect((await cliente().disputes.retrieve("dp_nova")).status).toBe("needs_response");
      await expect(cliente().disputes.retrieve("dp_x")).rejects.toMatchObject({ statusCode: 404 });
    } finally {
      writeFileSync(join(pasta, "estado.json"), JSON.stringify(ESTADO));
    }
  });

  it("o registro guarda só método, caminho, status e se veio a chave (nada de chave nem consulta)", () => {
    const texto = readFileSync(join(pasta, "log.jsonl"), "utf8");
    expect(texto).not.toContain(CHAVE);
    expect(texto).not.toContain("charge=");
    expect(texto).not.toContain("dz23_estorno_");
    expect(
      log().every((l) => Object.keys(l).sort().join() === "caminho,em,idempotencia,metodo,status"),
    ).toBe(true);
  });

  it("escuta só em 127.0.0.1 e recusa subir com chave fora do formato do e2e", async () => {
    const r = spawn(process.execPath, [join(RAIZ, "scripts", "e2e", "stripe-simulada.mjs")], {
      env: {
        PATH: process.env.PATH,
        STRIPE_SIMULADA_CHAVE: "sk_test_51RealDeVerdade",
        STRIPE_SIMULADA_ESTADO: join(pasta, "estado.json"),
        STRIPE_SIMULADA_LOG: join(pasta, "outro.jsonl"),
        STRIPE_SIMULADA_PORTA: "0",
      },
      stdio: "ignore",
    });
    const codigo = await new Promise<number | null>((ok) => r.on("exit", ok));
    expect(codigo).toBe(2);
    // o endereço que o servidor de fato abriu (servidor.address()), não o fonte
    expect(enderecoDeEscuta).toBe("127.0.0.1");
  });
});
