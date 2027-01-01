#!/usr/bin/env node
/**
 * Stripe simulada para o e2e (só 127.0.0.1, sem dependências), A2 do G0 da J6.
 *
 * Responde SÓ ao que o webhook da cobrança do cliente final consulta na API da
 * Stripe (src/lib/financeiro/cobranca-cliente-webhook.server.ts):
 *   GET /health                         prontidão (sem chave)
 *   GET /v1/payment_intents/:id         o PaymentIntent do estado (expand de
 *                                       latest_charge embute o charge do estado)
 *   GET /v1/refunds/:id                 o refund do estado
 *   GET /v1/refunds?charge=<ch>         a lista dos refunds desse charge (ou
 *       ?payment_intent=<pi>            desse PaymentIntent), paginada como a da
 *                                       Stripe (limit, starting_after)
 *   GET /v1/disputes/:id                a contestação do estado
 *   GET /v1/disputes                    a lista delas (created[gte]), numa página só
 *   POST /v1/refunds                    cria o refund (o botão "Estornar" do
 *                                       painel): exige Idempotency-Key, um
 *                                       PaymentIntent do estado e valor no saldo.
 *                                       O estado pode forçar a resposta
 *                                       (forcar_post_refunds): "recusar" (400,
 *                                       nada criado) ou "criar_e_falhar" (cria,
 *                                       mas o 1º POST de cada chave dá 500)
 * Qualquer outra rota ou método recebe 404 no formato de erro da Stripe e fica no
 * registro (o e2e reprova se aparecer alguma). Toda chamada sem "Authorization: Bearer
 * <STRIPE_SIMULADA_CHAVE>" recebe 401.
 *
 * O app só fala com ela pela válvula STRIPE_API_SIMULADA_URL, que tem seis
 * condições (src/lib/config/ambiente.server.ts, conferirStripeSimulada); a chave
 * tem o formato do e2e (sk_test_e2e + hex), que nunca é uma chave real.
 *
 * O estado (STRIPE_SIMULADA_ESTADO) é um JSON que o executor do e2e escreve e pode
 * trocar entre os passos (relido a cada pedido; o executor grava num arquivo
 * temporário e renomeia, para um pedido nunca ler o arquivo pela metade):
 *   { "payment_intents": { "<id>": {…} }, "charges": { "<id>": {…} },
 *     "refunds": { "<id>": {…} }, "disputes": { "<id>": {…} } }
 * Cada pedido (menos o /health) vira uma linha JSON em STRIPE_SIMULADA_LOG, também
 * os que dão 500: hora, método, caminho (sem a consulta), status e se veio a chave
 * de idempotência (só sim ou não). Não guarda cabeçalho, chave nem corpo.
 *
 * Variáveis: STRIPE_SIMULADA_CHAVE, STRIPE_SIMULADA_ESTADO e STRIPE_SIMULADA_LOG
 * (obrigatórias), STRIPE_SIMULADA_PORTA (padrão 4020; 0 = uma porta livre, que sai
 * no stdout como "stripe simulada em 127.0.0.1 na porta N").
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const chave = process.env.STRIPE_SIMULADA_CHAVE ?? "";
const arquivoDeEstado = process.env.STRIPE_SIMULADA_ESTADO ?? "";
const arquivoDeLog = process.env.STRIPE_SIMULADA_LOG ?? "";
// vazia (ou só espaços) vale o padrão: Number("") seria 0, a porta livre
const porta = Number((process.env.STRIPE_SIMULADA_PORTA ?? "").trim() || 4020);
if (!/^sk_test_e2e[0-9a-f]{32,}$/.test(chave) || !arquivoDeEstado || !arquivoDeLog) {
  console.error(
    "STRIPE_SIMULADA_CHAVE (sk_test_e2e + hex), STRIPE_SIMULADA_ESTADO e STRIPE_SIMULADA_LOG são obrigatórias",
  );
  process.exit(2);
}
if (!Number.isInteger(porta) || porta < 0 || porta > 65535) {
  console.error("STRIPE_SIMULADA_PORTA inválida");
  process.exit(2);
}

function autorizado(cabecalho) {
  const esperado = Buffer.from(`Bearer ${chave}`);
  const recebido = Buffer.from(String(cabecalho ?? ""));
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

function estado() {
  const lido = JSON.parse(readFileSync(arquivoDeEstado, "utf8"));
  return {
    payment_intents: lido.payment_intents ?? {},
    charges: lido.charges ?? {},
    refunds: lido.refunds ?? {},
    disputes: lido.disputes ?? {},
    // só o executor do e2e escreve: força a resposta do POST de refunds (fatia 4c)
    forcar: lido.forcar_post_refunds ?? null,
  };
}

function registrar(req, caminho, status) {
  // falha ao gravar o registro não derruba a resposta (vira uma linha no stderr; o
  // e2e reprova por registro faltando, não por um 500 enganoso)
  try {
    appendFileSync(
      arquivoDeLog,
      JSON.stringify({
        em: new Date().toISOString(),
        metodo: req.method,
        caminho,
        status,
        // só SE veio a chave de idempotência, nunca o valor dela
        idempotencia: Boolean(req.headers["idempotency-key"]),
      }) + "\n",
    );
  } catch (erro) {
    console.error("stripe simulada: não consegui gravar o registro:", erro?.message ?? erro);
  }
}

/** Só as chaves PRÓPRIAS do estado (um id "__proto__" ou "constructor" não acha nada). */
const proprio = (mapa, id) => (Object.hasOwn(mapa, id) ? mapa[id] : undefined);

/**
 * Os refunds criados por POST /v1/refunds (o botão "Estornar" do painel), em memória:
 * somem quando a simulada reinicia (cada execução do e2e sobe uma nova). porChave
 * guarda a chave de idempotência de cada um: a mesma chave devolve o mesmo refund.
 */
const criados = new Map();
const porChave = new Map();
/** As chaves cujo 1º POST já teve a resposta "perdida" (forcar_post_refunds). */
const jaFalhou = new Set();
/** Os refunds do estado (arquivo) mais os criados aqui. */
const todosOsRefunds = () => ({ ...estado().refunds, ...Object.fromEntries(criados) });
const LIMITE_CORPO = 16 * 1024;

function responder(res, status, corpo) {
  res.writeHead(status, { "Content-Type": "application/json", "Request-Id": "req_simulada" });
  res.end(JSON.stringify(corpo));
}

const naoAchado = (o) => ({
  error: {
    type: "invalid_request_error",
    code: "resource_missing",
    message: `No such ${o}`,
  },
});

/** Nome de rota decodificado; percentual malformado vira null (400), nunca exceção. */
function decodificar(texto) {
  try {
    return decodeURIComponent(texto);
  } catch {
    return null;
  }
}

/**
 * POST /v1/refunds, como a Stripe: exige a chave de idempotência (sem ela, 400, para
 * o e2e provar que o produto a manda), um PaymentIntent do estado e um valor dentro
 * do saldo; devolve o refund (succeeded) e guarda em memória; a mesma chave devolve
 * o mesmo refund, sem criar outro.
 */
function criarRefund(req, corpo, fim) {
  const chave = String(req.headers["idempotency-key"] ?? "");
  if (!chave) {
    return fim(400, {
      error: {
        type: "invalid_request_error",
        code: "idempotency_key_required",
        message: "a Stripe simulada exige Idempotency-Key no POST de refunds",
      },
    });
  }
  const forcar = estado().forcar;
  if (forcar === "recusar") {
    // a recusa de negócio da Stripe (400 invalid_request_error), sem criar nada
    return fim(400, {
      error: {
        type: "invalid_request_error",
        code: "charge_disputed",
        message: "recusa forçada pelo e2e (forcar_post_refunds)",
      },
    });
  }
  const p = new URLSearchParams(corpo ?? "");
  // os parâmetros do pedido, em ordem estável: a mesma chave com outros parâmetros é
  // recusada (idempotency_error), como a Stripe faz
  const assinatura = JSON.stringify(
    [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  if (porChave.has(chave)) {
    const anterior = porChave.get(chave);
    if (anterior.assinatura !== assinatura) {
      return fim(400, {
        error: {
          type: "idempotency_error",
          message: "Idempotency-Key reusada com outros parâmetros",
        },
      });
    }
    return fim(200, criados.get(anterior.id));
  }
  const piId = p.get("payment_intent") ?? "";
  const pi = proprio(estado().payment_intents, piId);
  if (!pi) return fim(400, naoAchado(`payment_intent: '${piId}'`));
  const jaDevolvido = Object.values(todosOsRefunds())
    .filter((r) => r && r.payment_intent === piId && ["succeeded", "pending"].includes(r.status))
    .reduce((t, r) => t + Number(r.amount ?? 0), 0);
  const saldo = Number(pi.amount ?? 0) - jaDevolvido;
  const valor = p.has("amount") ? Number(p.get("amount")) : saldo;
  if (!Number.isInteger(valor) || valor <= 0) {
    return fim(400, {
      error: {
        type: "invalid_request_error",
        code: "parameter_invalid_integer",
        message: "amount precisa ser um inteiro positivo",
      },
    });
  }
  if (valor > saldo) {
    return fim(400, {
      error: {
        type: "invalid_request_error",
        code: saldo <= 0 ? "charge_already_refunded" : "amount_too_large",
        message: "valor fora do saldo do PaymentIntent",
      },
    });
  }
  const metadata = {};
  for (const [k, v] of p) {
    const m = k.match(/^metadata\[(.+)\]$/);
    if (m) metadata[m[1]] = v;
  }
  const charge =
    typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null);
  const refund = {
    id: `re_simulado_${randomBytes(8).toString("hex")}`,
    object: "refund",
    amount: valor,
    currency: pi.currency ?? "brl",
    status: "succeeded",
    charge,
    payment_intent: piId,
    created: Math.floor(Date.now() / 1000),
    failure_reason: null,
    metadata,
  };
  criados.set(refund.id, refund);
  porChave.set(chave, { id: refund.id, assinatura });
  if (forcar === "criar_e_falhar" && !jaFalhou.has(chave)) {
    // o refund foi CRIADO (fica na lista e no retrieve), mas a resposta "se perde":
    // 500 só no 1º POST desta chave; o mesmo pedido depois devolve o mesmo refund
    jaFalhou.add(chave);
    return fim(500, {
      error: { type: "api_error", message: "resposta perdida, forçada pelo e2e" },
    });
  }
  return fim(200, refund);
}

function tratar(req, res, corpo) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const caminho = url.pathname;
  const fim = (status, corpo) => {
    registrar(req, caminho, status);
    responder(res, status, corpo);
  };
  if (req.method === "GET" && caminho === "/health") {
    // pronta só com o estado legível (senão os pedidos reais dariam 500)
    try {
      estado();
    } catch {
      res.writeHead(503, { "Content-Type": "text/plain" });
      return res.end("estado ilegível");
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("ok");
  }
  if (!autorizado(req.headers.authorization)) {
    return fim(401, {
      error: { type: "invalid_request_error", message: "Invalid API Key provided" },
    });
  }
  if (req.method === "POST" && caminho === "/v1/refunds") return criarRefund(req, corpo, fim);
  if (req.method !== "GET") return fim(404, naoAchado("route (só GET e o POST de refunds)"));

  const pi = caminho.match(/^\/v1\/payment_intents\/([^/]+)$/);
  if (pi) {
    const id = decodificar(pi[1]);
    if (id === null) return fim(400, naoAchado("payment_intent (id malformado)"));
    const e = estado();
    const objeto = proprio(e.payment_intents, id);
    if (!objeto) return fim(404, naoAchado(`payment_intent: '${id}'`));
    // o SDK manda expand[0]=…, expand[1]=… (aceita também expand[]=…)
    const expandir = [...url.searchParams.entries()].some(
      ([k, v]) => /^expand\[\d*\]$/.test(k) && v === "latest_charge",
    );
    // sem expand, ou sem charge ainda (latest_charge null, como a Stripe devolve
    // num PaymentIntent sem cobrança), o objeto vai como está
    if (!expandir || objeto.latest_charge === null || objeto.latest_charge === undefined) {
      return fim(200, objeto);
    }
    // expand de um charge que não está no estado é erro do estado, nunca um 200
    // com latest_charge ainda como texto (o webhook leria o meio de pagamento errado)
    const charge =
      typeof objeto.latest_charge === "string"
        ? proprio(e.charges, objeto.latest_charge)
        : objeto.latest_charge;
    if (!charge || typeof charge !== "object") {
      return fim(500, {
        error: { type: "api_error", message: "estado sem o charge de latest_charge" },
      });
    }
    return fim(200, { ...objeto, latest_charge: charge });
  }

  const refund = caminho.match(/^\/v1\/refunds\/([^/]+)$/);
  if (refund) {
    const id = decodificar(refund[1]);
    if (id === null) return fim(400, naoAchado("refund (id malformado)"));
    const objeto = proprio(todosOsRefunds(), id);
    return objeto ? fim(200, objeto) : fim(404, naoAchado(`refund: '${id}'`));
  }

  if (caminho === "/v1/refunds") {
    const charge = url.searchParams.get("charge");
    const doPi = url.searchParams.get("payment_intent");
    if (!charge && !doPi) {
      return fim(400, naoAchado("charge ou payment_intent (a lista só é simulada por um deles)"));
    }
    // paginação como a da Stripe: do mais novo para o mais antigo (created, e o id
    // para desempatar, sem depender do idioma), limit (1 a 100, padrão 10) e o
    // cursor starting_after; has_more diz se há página seguinte
    const todos = Object.values(todosOsRefunds())
      .filter((r) => r && (charge ? r.charge === charge : r.payment_intent === doPi))
      .sort(
        (a, b) =>
          Number(b.created ?? 0) - Number(a.created ?? 0) ||
          (String(a.id) < String(b.id) ? 1 : String(a.id) > String(b.id) ? -1 : 0),
      );
    const limite = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 10) || 10));
    const depoisDe = url.searchParams.get("starting_after");
    let inicio = 0;
    if (depoisDe) {
      const i = todos.findIndex((r) => r.id === depoisDe);
      if (i < 0) return fim(400, naoAchado(`refund (starting_after '${depoisDe}')`));
      inicio = i + 1;
    }
    const data = todos.slice(inicio, inicio + limite);
    return fim(200, {
      object: "list",
      data,
      has_more: inicio + limite < todos.length,
      url: "/v1/refunds",
    });
  }

  const contestacao = caminho.match(/^\/v1\/disputes\/([^/]+)$/);
  if (contestacao) {
    const id = decodificar(contestacao[1]);
    if (id === null) return fim(400, naoAchado("dispute (id malformado)"));
    const objeto = proprio(estado().disputes, id);
    return objeto ? fim(200, objeto) : fim(404, naoAchado(`dispute: '${id}'`));
  }
  if (caminho === "/v1/disputes") {
    const desde = Number(url.searchParams.get("created[gte]") ?? 0);
    const data = Object.values(estado().disputes).filter((d) => Number(d.created ?? 0) >= desde);
    return fim(200, { object: "list", data, has_more: false, url: "/v1/disputes" });
  }

  return fim(404, naoAchado("route (fora do contrato da Stripe simulada)"));
}

/** Lê o corpo do POST até LIMITE_CORPO (passou, 413); GET segue sem corpo. */
function comCorpo(req, res, seguir) {
  if (req.method !== "POST") return seguir(null);
  let total = 0;
  const pedacos = [];
  let estourou = false;
  req.on("data", (p) => {
    if (estourou) return;
    total += p.length;
    if (total > LIMITE_CORPO) {
      estourou = true;
      let caminho = "(alvo inválido)";
      try {
        caminho = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      } catch {
        // alvo do pedido que nem vira URL: registra sem o caminho
      }
      registrar(req, caminho, 413);
      responder(res, 413, { error: { type: "invalid_request_error", message: "corpo grande" } });
      return;
    }
    pedacos.push(p);
  });
  req.on("end", () => {
    if (!estourou) seguir(Buffer.concat(pedacos).toString("utf8"));
  });
  // cliente que cai no meio do corpo: nada a responder, e o erro não derruba a simulada
  req.on("error", (erro) => {
    console.error("stripe simulada: pedido interrompido:", erro?.message ?? erro);
  });
}

const servidor = createServer((req, res) =>
  comCorpo(req, res, (corpo) => atender(req, res, corpo)),
);

function atender(req, res, corpo) {
  try {
    tratar(req, res, corpo);
  } catch (erro) {
    // estado ilegível e afins: 500, uma linha no stderr e o pedido no registro (o
    // e2e confere o registro), sem derrubar o simulador
    console.error("stripe simulada: erro ao tratar pedido:", erro?.message ?? erro);
    let caminho = "(alvo inválido)";
    try {
      caminho = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      // alvo do pedido que nem vira URL: registra sem o caminho
    }
    registrar(req, caminho, 500);
    if (!res.headersSent)
      responder(res, 500, { error: { type: "api_error", message: "simulador" } });
    else res.end();
  }
}

servidor.on("error", (erro) => {
  // porta ocupada e afins: mensagem curta e saída 2, como as outras recusas
  console.error(`stripe simulada: não consegui escutar: ${erro?.message ?? erro}`);
  process.exit(2);
});
servidor.listen(porta, "127.0.0.1", () => {
  const endereco = servidor.address();
  const real = typeof endereco === "object" && endereco ? endereco : { address: "?", port: porta };
  console.log(`stripe simulada em ${real.address} na porta ${real.port}`);
});
