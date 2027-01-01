/**
 * A resposta da equipe que não sai, do clique à tela: a fila, o worker, o hub e os clientes
 * da Evolution e da Meta são os reais. Só a rede e o banco são dublês; as RPCs da trava têm
 * as transições da migração 20261124001900, e enqueue_whatsapp_reply a idempotência da
 * 20261124003386.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  trava: new Map<string, { situacao: string; recibo: string | null; tentativa: number }>(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution-status-fence.server", () => ({
  captureEvolutionStatusSnapshot: async () => ({
    generation: 7,
    instanceName: "qa",
    status: "connected",
    desiredState: "present",
    leaseActive: false,
  }),
  applyEvolutionStatusSnapshot: async (_loja: string, _foto: unknown, status: string) => ({
    applied: true,
    status,
    instanceName: "qa",
    generation: 7,
  }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/realtime/observability.server", () => ({
  logEvent: vi.fn(),
  logError: vi.fn(),
  metricCounter: vi.fn(),
  METRICS: new Proxy({}, { get: (_t, k) => String(k) }),
}));

import { AVISOS_DE_ENVIO, REGRA_NAO_RESPONDEU } from "@/lib/atendimento/aviso-de-envio";
import { idDoReenvio } from "@/lib/atendimento/id-do-reenvio";
import { processOutboxBatch } from "@/lib/realtime/outbox-consumer.server";
import "@/lib/realtime/channel-handlers.server";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const CONVERSA = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
const MENSAGEM = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
type Linha = Record<string, unknown>;

const tabela = (nome: string) => estado.sb!.tabelas[nome]!;
const mensagem = (id = MENSAGEM) => tabela("whatsapp_messages").find((m) => m.id === id)!;
const evento = (id = MENSAGEM) => tabela("outbox_events").find((e) => e.aggregate_id === id)!;

/** enqueue_whatsapp_reply: o mesmo id não enfileira de novo. */
function enfileirar(id: string) {
  if (mensagem(id)) return;
  tabela("whatsapp_messages").push({
    id,
    conversation_id: CONVERSA,
    shop_id: LOJA,
    direction: "outbound",
    body: "Olá!",
    status: "queued",
    external_id: null,
    error: null,
  });
  tabela("outbox_events").push({
    id: `fila-${id}`,
    tenant_id: LOJA,
    event_id: `evento-${id}`,
    event_type: "WHATSAPP_REPLY_REQUESTED",
    aggregate_id: id,
    channel: "whatsapp",
    status: "PENDING",
    payload: { shop_id: LOJA, conversation_id: CONVERSA, message_id: id, text: "Olá!" },
    attempt_count: 0,
    max_attempts: 5,
    delivery_started_at: null,
  });
}

const RPCS = {
  brizu_reconciliar_campanhas_whatsapp: () => 0,
  // entrega o que está PENDING, sem esperar o intervalo entre as tentativas
  claim_outbox_events: () =>
    tabela("outbox_events")
      .filter((e) => e.status === "PENDING")
      .map((e) => Object.assign(e, { status: "PROCESSING", claim_token: "vez" }))
      .map((e) => ({ ...e })),
  brizu_whatsapp_reservar_envio: (a: unknown) => {
    const chave = (a as { _external_id: string })._external_id;
    const e = estado.trava.get(chave);
    if (e?.situacao === "enviado") return [{ situacao: "enviado", provider_message_id: e.recibo }];
    if (e && e.situacao !== "falhou") return [{ situacao: "em_andamento" }];
    const tentativa = (e?.tentativa ?? 0) + 1;
    estado.trava.set(chave, { situacao: "reservado", recibo: null, tentativa });
    return [{ situacao: "reservado", provider_message_id: null, tentativa }];
  },
  ...Object.fromEntries(
    (
      [
        ["brizu_whatsapp_iniciar_envio", "enviando"],
        ["brizu_whatsapp_concluir_envio", "enviado"],
        ["brizu_whatsapp_marcar_incerto", "incerto"],
        ["brizu_whatsapp_liberar_envio", "falhou"],
      ] as const
    ).map(([nome, situacao]) => [
      nome,
      (a: unknown) => {
        const { _external_id, _provider_message_id } = a as Record<string, string>;
        const e = estado.trava.get(_external_id!)!;
        Object.assign(e, { situacao, recibo: _provider_message_id ?? null });
        return true;
      },
    ]),
  ),
};

function montar(provedor: "evolution" | "meta") {
  estado.trava.clear();
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id: LOJA, active_whatsapp_provider: provedor, whatsapp_status: "connected" }],
      integration_providers: [
        {
          shop_id: LOJA,
          provider: "cloud_api",
          kind: "whatsapp",
          enabled: true,
          config: { phone_number_id: "1" },
          secret_refs: { access_token: "synthetic-test-only" },
        },
      ],
      whatsapp_conversations: [{ id: CONVERSA, shop_id: LOJA, phone: "+5511999999999" }],
      whatsapp_messages: [],
      outbox_events: [],
      whatsapp_message_logs: [],
      dead_letter_events: [],
    },
    { gravar: true, rpc: RPCS },
  );
  enfileirar(MENSAGEM);
}

let posts = 0;
function rede(responder: () => Response | Promise<Response>) {
  posts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      if (String(url).includes("/instance/connectionState/"))
        return new Response(JSON.stringify({ state: "open" }), { status: 200 });
      posts += 1;
      return responder();
    }),
  );
}
/** Roda a fila até não haver mais nada a fazer; o desfecho incerto faz o lote reclamar. */
async function rodarAFila() {
  for (let i = 0; i < 8; i++)
    await processOutboxBatch().catch((e: Error) => {
      if (e.message !== "outbox_batch_persistence_failed") throw e;
    });
}
const json = (status: number, corpo: unknown) => () =>
  new Response(JSON.stringify(corpo), { status });
const evolution = (status: number, message: unknown) =>
  json(status, { status, error: "x", response: { message } });
const meta = (status: number, code?: number) =>
  json(status, { error: { message: "detalhe do provedor", code } });
const deRede = (code: string) => () =>
  Promise.reject(
    new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }),
  );

beforeEach(() => {
  vi.stubEnv("EVOLUTION_API_URL", "https://provider.example.invalid");
  vi.stubEnv("EVOLUTION_API_KEY", "synthetic-test-only");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Caso = [string, "evolution" | "meta", () => Response | Promise<Response>, string];
const SEM_WHATSAPP = evolution(400, [{ jid: "x", exists: false, number: "5511999999999" }]);

describe("recusa certa: termina na primeira tentativa e diz o que fazer", () => {
  it.each<Caso>([
    ["número sem WhatsApp", "evolution", SEM_WHATSAPP, AVISOS_DE_ENVIO.numero],
    [
      "pedido fora do esquema",
      "evolution",
      evolution(400, [["text is required"]]),
      AVISOS_DE_ENVIO.padrao,
    ],
    [
      "chave do servidor",
      "evolution",
      evolution(401, "Unauthorized"),
      AVISOS_DE_ENVIO.indisponivel,
    ],
    ["instância apagada", "evolution", evolution(404, ["x"]), AVISOS_DE_ENVIO.desconectado],
    ["arquivo grande", "evolution", evolution(413, ["x"]), AVISOS_DE_ENVIO.arquivo],
    ["24 horas", "meta", meta(400, 131047), AVISOS_DE_ENVIO.janela],
    ["token vencido", "meta", meta(401, 190), AVISOS_DE_ENVIO.conexaoVencida],
    ["não entregável", "meta", meta(400, 131026), AVISOS_DE_ENVIO.numero],
    ["parâmetro inválido", "meta", meta(400, 100), AVISOS_DE_ENVIO.padrao],
  ])("%s (%s)", async (_caso, provedor, resposta, frase) => {
    montar(provedor);
    rede(resposta);
    await rodarAFila();
    expect(posts).toBe(1);
    expect(mensagem()).toMatchObject({ status: "failed", error: frase });
    // o código fica com quem opera
    const codigo = expect.stringMatching(/^permanente: whatsapp_(evolution_recusou|meta_delivery)/);
    expect(evento()).toMatchObject({ status: "DEAD_LETTER", last_error: codigo });
    expect(tabela("dead_letter_events")).toEqual([expect.objectContaining({ error: codigo })]);
  });
});

describe("recusa passageira: tenta cinco vezes e só então diz que não saiu", () => {
  it.each<Caso>([
    ["429", "evolution", evolution(429, "x"), AVISOS_DE_ENVIO.indisponivel],
    ["conexão recusada", "evolution", deRede("ECONNREFUSED"), AVISOS_DE_ENVIO.indisponivel],
    ["429", "meta", meta(429), AVISOS_DE_ENVIO.indisponivel],
    ["limite com HTTP 400", "meta", meta(400, 130429), AVISOS_DE_ENVIO.indisponivel],
    ["serviço da Meta fora, com HTTP 400", "meta", meta(400, 131016), AVISOS_DE_ENVIO.padrao],
    ["código que não conhecemos", "meta", meta(400, 999999), AVISOS_DE_ENVIO.padrao],
  ])("%s (%s)", async (_caso, provedor, resposta, frase) => {
    montar(provedor);
    rede(resposta);
    await rodarAFila();
    expect(posts).toBe(5);
    expect(mensagem()).toMatchObject({ status: "failed", error: frase });
    const codigo = expect.stringMatching(
      /^whatsapp_(evolution_delivery_failed:|meta_limite$|meta_delivery_failed:outra$)/,
    );
    expect(evento()).toMatchObject({ status: "DEAD_LETTER", last_error: codigo });
  });

  it("aceita na segunda: sai uma vez", async () => {
    montar("evolution");
    rede(() => (posts === 1 ? deRede("ECONNREFUSED")() : json(200, { key: { id: "wamid" } })()));
    await rodarAFila();
    expect(posts).toBe(2);
    expect(mensagem()).toMatchObject({ status: "sent", external_id: "wamid", error: null });
  });
});

describe("ATAQUE: pode ter saído, e o sistema tenta de novo", () => {
  const prazo = () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
  it.each<[string, "evolution" | "meta", () => Response | Promise<Response>]>([
    ["503", "evolution", evolution(503, ["x"])],
    ["408", "evolution", evolution(408, ["x"])],
    ["409, que não prova a recusa", "evolution", evolution(409, ["x"])],
    ["422, que não prova a recusa", "evolution", evolution(422, ["x"])],
    ["prazo", "evolution", prazo],
    ["conexão caída no meio", "evolution", deRede("ECONNRESET")],
    // a v2.3.7 devolve 400 também quando o erro veio DEPOIS do envio
    ["400 com o texto do erro", "evolution", evolution(400, ["Error: Timed Out"])],
    ["400 sem corpo legível", "evolution", () => new Response("Bad Request", { status: 400 })],
    ["503", "meta", meta(503)],
    ["408", "meta", meta(408)],
    ["prazo", "meta", prazo],
  ])("%s (%s): um POST só, mesmo que o evento volte à fila", async (_caso, provedor, resposta) => {
    montar(provedor);
    rede(resposta);
    await rodarAFila();
    expect(posts).toBe(1);
    // alguém devolve o evento à fila: a trava não deixa sair outra vez
    Object.assign(evento(), { status: "PENDING", delivery_started_at: null });
    await rodarAFila();
    expect(posts).toBe(1);
    const { status, error } = mensagem() as Linha;
    expect(status).toBe("queued");
    expect(error).toMatch(/^delivery_confirmation_pending:/);
  });
});

it("ATAQUE: a trava cai com exceção depois do POST, na última tentativa: não diz que não saiu", async () => {
  montar("evolution");
  Object.assign(evento(), { attempt_count: 4 });
  rede(evolution(503, ["x"]));
  const rpc = estado.sb!.rpc;
  estado.sb!.rpc = ((nome: string, args: unknown) => {
    if (nome === "brizu_whatsapp_marcar_incerto") throw new TypeError("fetch failed");
    return (rpc as (n: string, a: unknown) => unknown).call(estado.sb, nome, args);
  }) as typeof rpc;
  await rodarAFila();
  expect(posts).toBe(1);
  expect(mensagem()).toMatchObject({
    status: "queued",
    error: expect.stringMatching(/^delivery_confirmation_pending:/),
  });
});

describe("resposta automática (20261124003645): conferida de novo antes de sair", () => {
  const automatica = (vale: () => unknown) => {
    montar("evolution");
    Object.assign(evento().payload as Linha, { resposta_automatica: true });
    const rpc = estado.sb!.rpc;
    const pedidos: unknown[] = [];
    estado.sb!.rpc = ((nome: string, args: unknown) => {
      if (nome !== "brizu_resposta_automatica_vale")
        return (rpc as (n: string, a: unknown) => unknown).call(estado.sb, nome, args);
      pedidos.push(args);
      return Promise.resolve(vale());
    }) as typeof rpc;
    rede(json(200, { key: { id: "wamid" } }));
    return pedidos;
  };

  it("a conversa segue livre: sai uma vez", async () => {
    const pedidos = automatica(() => ({ data: true, error: null }));
    await rodarAFila();
    expect(pedidos).toEqual([{ _shop_id: LOJA, _message_id: MENSAGEM }]);
    expect(posts).toBe(1);
    expect(mensagem()).toMatchObject({ status: "sent", external_id: "wamid" });
  });

  it("a equipe assumiu ou passou do prazo: não sai, e a equipe lê que ela não foi enviada", async () => {
    automatica(() => ({ data: false, error: null }));
    await rodarAFila();
    expect(posts).toBe(0);
    expect(mensagem()).toMatchObject({ status: "failed", error: REGRA_NAO_RESPONDEU });
    expect(evento().status).toBe("DELIVERED");
  });

  it("sem a resposta do banco: tenta de novo, sem enviar às cegas", async () => {
    let vezes = 0;
    automatica(() =>
      ++vezes === 1 ? { data: null, error: { code: "57014" } } : { data: true, error: null },
    );
    await rodarAFila();
    expect(vezes).toBe(2);
    expect(posts).toBe(1);
    expect(mensagem().status).toBe("sent");
  });
});

describe("ATAQUE: dois toques em Tentar novamente", () => {
  it("a recusa certa liberou a trava, e a resposta sai uma vez só", async () => {
    montar("evolution");
    rede(SEM_WHATSAPP);
    await rodarAFila();
    expect(mensagem().status).toBe("failed");

    rede(json(200, { key: { id: "wamid" } }));
    const reenvio = idDoReenvio(MENSAGEM);
    enfileirar(idDoReenvio(MENSAGEM));
    enfileirar(idDoReenvio(MENSAGEM));
    await rodarAFila();
    // o terceiro toque, depois de entregue
    enfileirar(idDoReenvio(MENSAGEM));
    await rodarAFila();
    expect(posts).toBe(1);
    expect(tabela("whatsapp_messages")).toHaveLength(2);
    expect(mensagem(reenvio)).toMatchObject({ status: "sent" });
    expect(mensagem().status).toBe("failed");
  });

  it("o reenvio que também falhou pode ser tentado de novo", async () => {
    montar("evolution");
    rede(SEM_WHATSAPP);
    await rodarAFila();
    const segundo = idDoReenvio(MENSAGEM);
    enfileirar(segundo);
    await rodarAFila();
    expect(mensagem(segundo).status).toBe("failed");
    rede(json(200, { key: { id: "wamid" } }));
    enfileirar(idDoReenvio(segundo));
    await rodarAFila();
    expect(posts).toBe(1);
    expect(mensagem(idDoReenvio(segundo)).status).toBe("sent");
  });
});
