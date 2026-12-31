/**
 * Evolution webhook — persiste mensagem + intenção Sofia atomicamente.
 *
 * O webhook do Evolution deve confirmar entrega em <5s ou o servidor faz retry
 * e duplica mensagens. O webhook só confirma depois de a mensagem e o outbox
 * terem sido persistidos pela mesma RPC, enquanto o worker despacha depois.
 * Este teste mocka o supabaseAdmin para garantir que:
 *  - O handler retorna 200 sem executar a Sofia no request.
 *  - O HMAC é validado via header `apikey`.
 *  - Instância desconhecida retorna o mesmo 401 genérico das demais falhas de autenticação.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Mocks compartilhados (preenchidos por teste)
let mockShop: { id: string; ai_auto_reply_enabled?: boolean } | null = { id: "shop-1" };
let mensagemGravada: { id: string } | null = { id: "msg-1" };
let dentroDoTeto = true;
let recusaJaAnotada = false;
const transcrever = vi.fn(async () => "quero marcar um corte");
vi.mock("@/lib/atendimento/stt.server", () => ({ transcribeWhatsAppAudio: () => transcrever() }));
const mockSecret = "test-evolution-secret";
const rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
const updateCalls: Array<{ table: string; patch: Record<string, unknown> }> = [];
const eqCalls: Array<{ table: string; column: string; value: unknown }> = [];
// toda escrita (insert/upsert), para provar que um evento NÃO gravou nada
const writeCalls: Array<{ table: string; op: string; row: unknown }> = [];
let persistRpcError: string | null = null;
let presenca: { data: unknown; error: unknown } = { data: null, error: null };
let planoComWhatsApp = true;
const enviar = vi.fn(async (_loja: string, _fone: string, _texto: string) => ({
  sent: true,
  externalId: "resp-1",
}));
vi.mock("@/lib/atendimento/evolution.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/evolution.server")>()),
  sendTextForShop: (loja: string, fone: string, texto: string) => enviar(loja, fone, texto),
}));
let saida: { data: unknown; error: unknown } = { data: null, error: null };
let aConferir = false;
let erroAoConferir = false;
let bloqueado: boolean | null = false;
let prova: string | null = null;
const enviarPeloHub = vi.fn(async (_entrada: unknown) => ({ id: "prov-1", status: "sent" }));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({
  sendText: (entrada: unknown) => enviarPeloHub(entrada),
}));
let persistRpcResult = [
  {
    message_id: "msg-1",
    message_inserted: true,
    outbox_id: "outbox-1",
    outbox_enqueued: true,
  },
];

vi.mock("@/integrations/supabase/client.server", () => {
  const makeBuilder = (table: string) => {
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (row: unknown) => {
        writeCalls.push({ table, op: "insert", row });
        return b;
      },
      update: (patch: Record<string, unknown>) => {
        updateCalls.push({ table, patch });
        return b;
      },
      upsert: (row: unknown) => {
        writeCalls.push({ table, op: "upsert", row });
        return b;
      },
      delete: () => {
        writeCalls.push({ table, op: "delete", row: null });
        return b;
      },
      eq: (column: string, value: unknown) => {
        eqCalls.push({ table, column, value });
        return b;
      },
      gte: () => b,
      lte: () => b,
      in: () => b,
      not: () => b,
      order: () => b,
      limit: () => b,
      single: async () => {
        if (table === "shops") return { data: mockShop, error: null };
        if (table === "shop_secrets")
          return { data: { evolution_webhook_secret: mockSecret }, error: null };
        if (table === "whatsapp_conversations") return { data: { id: "conv-1" }, error: null };
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        if (table === "shops") return { data: mockShop, error: null };
        if (table === "shop_secrets")
          return { data: { evolution_webhook_secret: mockSecret }, error: null };
        if (table === "whatsapp_conversations") return { data: { id: "conv-1" }, error: null };
        if (table === "whatsapp_messages") return { data: mensagemGravada, error: null };
        return { data: null, error: null };
      },
      then: (fn: (v: { data: null; error: null }) => unknown) =>
        Promise.resolve({ data: null, error: null }).then(fn),
    };
    return b;
  };
  return {
    supabaseAdmin: {
      from: (t: string) => makeBuilder(t),
      rpc: async (name: string, params: Record<string, unknown>) => {
        rpcCalls.push({ name, params });
        if (name === "brizu_confirmar_presenca") return presenca;
        if (name === "brizu_resposta_a_conferir")
          return erroAoConferir
            ? { data: null, error: { message: "caiu" } }
            : { data: aConferir, error: null };
        if (name === "brizu_numero_bloqueado") return { data: bloqueado, error: null };
        if (name === "brizu_sair_das_ofertas") return saida;
        if (name === "brizu_receber_prova_do_numero") return { data: prova, error: null };
        if (name === "brizu_recurso_liberado") return { data: planoComWhatsApp, error: null };
        if (name === "persist_whatsapp_message_with_sofia_outbox") {
          return {
            data: persistRpcError
              ? null
              : persistRpcResult.map((row) =>
                  params.p_sofia_idempotency_key
                    ? row
                    : { ...row, outbox_id: null, outbox_enqueued: false },
                ),
            error: persistRpcError ? { message: persistRpcError } : null,
          };
        }
        return { data: null, error: null };
      },
    },
  };
});

vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string) =>
    chave.startsWith("sofia-wa:")
      ? { allowed: dentroDoTeto, count: 99 }
      : { allowed: !(recusaJaAnotada && chave.startsWith("evolution-segredo-errado:")) },
  getClientIp: () => "127.0.0.1",
  tooManyRequests: () => new Response("rate", { status: 429 }),
}));

// Simula Sofia que só termina quando o teste libera (sem espera fixa): se o
// webhook a aguardasse, a resposta ficaria presa no portão e o teste falharia.
let sofiaCallCount = 0;
let liberarSofia: () => void = () => {};
let portaoSofia = new Promise<void>((r) => (liberarSofia = r));
vi.mock("@/lib/sofia/sofia-barber.server", () => ({
  sofiaBarberReply: vi.fn(async () => {
    sofiaCallCount++;
    await portaoSofia;
    return { ok: true, text: "olá" };
  }),
}));

vi.mock("@/lib/infra/observability.server", () => ({
  reportError: async () => {},
}));

// Aquecimento: a primeira carga da rota (e de tudo que ela puxa) custa vários segundos e, dentro do
// primeiro caso, estourava o limite de 5 s com a máquina disputada. Pagar aqui deixa cada caso medindo só a regra.
await import("@/routes/api/public/evolution-webhook/$instanceId");
// a rota carrega estes sob demanda dentro do tratador; sem isto o primeiro caso que os alcança paga a carga
await import("@/lib/atendimento/evolution.server");
await import("@/lib/infra/observability.server");
await import("@/integrations/supabase/client.server");

describe("evolution-webhook (durable Sofia outbox)", () => {
  // Percorre uma vez o caminho da confirmação de presença (rota, formatação de data, envio) com o
  // prazo próprio do gancho: o custo da primeira passagem não cai dentro do primeiro caso, de 5 s.
  beforeAll(async () => {
    presenca = confirmado;
    await receber("1");
  });

  beforeEach(() => {
    sofiaCallCount = 0;
    portaoSofia = new Promise<void>((r) => (liberarSofia = r));
    mockShop = { id: "shop-1" };
    mensagemGravada = { id: "msg-1" };
    dentroDoTeto = true;
    rpcCalls.length = 0;
    updateCalls.length = 0;
    eqCalls.length = 0;
    writeCalls.length = 0;
    persistRpcError = null;
    planoComWhatsApp = true;
    presenca = { data: { resultado: "nada" }, error: null };
    enviar.mockClear();
    persistRpcResult = [
      {
        message_id: "msg-1",
        message_inserted: true,
        outbox_id: "outbox-1",
        outbox_enqueued: true,
      },
    ];
  });
  afterEach(() => {
    liberarSofia();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("responde 200 em <1s depois de assegurar a mensagem e o outbox sem chamar Sofia", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const body = JSON.stringify({
      event: "messages.upsert",
      instance: "dz23_shop1",
      apikey: mockSecret,
      data: {
        messages: [
          {
            key: { id: "ext-1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
            pushName: "Cliente Teste",
            message: { conversation: "oi" },
          },
        ],
      },
    });

    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body,
    });

    const t0 = Date.now();
    const res = await handler({ request, params: { instanceId: "dz23_shop1" } });
    const elapsed = Date.now() - t0;

    expect(res.status).toBe(200);
    expect(elapsed).toBeLessThan(1000);
    expect(sofiaCallCount).toBe(0);
    expect(rpcCalls).toContainEqual({
      name: "persist_whatsapp_message_with_sofia_outbox",
      params: expect.objectContaining({
        p_shop_id: "shop-1",
        p_conversation_id: "conv-1",
        p_external_id: "ext-1",
        p_sofia_idempotency_key: "evolution:dz23_shop1:ext-1",
      }),
    });
  }, 10_000);

  const receber = async (texto: string, extra: Record<string, unknown> = {}, status = 200) => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.upsert",
        instance: "dz23_shop1",
        apikey: mockSecret,
        data: {
          messages: [
            {
              key: { id: "ext-9", remoteJid: "5561999990000@s.whatsapp.net", fromMe: false },
              message: { conversation: texto },
              ...extra,
            },
          ],
        },
      }),
    });
    expect((await handler({ request, params: { instanceId: "dz23_shop1" } })).status).toBe(status);
  };
  const chaveDaSofia = () =>
    rpcCalls.find((c) => c.name === "persist_whatsapp_message_with_sofia_outbox")!.params
      .p_sofia_idempotency_key;
  const saidas = () =>
    writeCalls.filter((c) => c.table === "whatsapp_messages" && c.op === "insert");
  const confirmado = {
    data: { resultado: "confirmado", inicio: "2099-01-02T16:00:00Z", fuso: "America/Sao_Paulo" },
    error: null,
  };

  it("resposta ao lembrete: confirma, responde uma linha e não chama a Sofia", async () => {
    presenca = confirmado;
    await receber("1");
    expect(rpcCalls.find((c) => c.name === "brizu_confirmar_presenca")).toEqual({
      name: "brizu_confirmar_presenca",
      params: { _shop_id: "shop-1", _telefone: "5561999990000" },
    });
    expect(chaveDaSofia()).toBeNull();
    const texto = "Presença confirmada para sex, 02/01 às 13:00, obrigado!";
    expect(enviar.mock.calls).toEqual([["shop-1", "5561999990000", texto]]);
    expect(saidas()).toEqual([
      expect.objectContaining({ row: expect.objectContaining({ body: texto, status: "sent" }) }),
    ]);
  });

  it("resposta de quem pode ter herdado o número: sem presença, sem Sofia, vai para a equipe", async () => {
    aConferir = true;
    presenca = confirmado;
    await receber("1");
    aConferir = false;
    expect(rpcCalls.map((c) => c.name)).not.toContain("brizu_confirmar_presenca");
    expect(enviar).not.toHaveBeenCalled();
    expect(
      rpcCalls.find((c) => c.name === "persist_whatsapp_message_with_sofia_outbox")!.params
        .p_sofia_idempotency_key,
    ).toBeNull();
  });

  it("sem a resposta do banco sobre quem herdou o número, a entrega é recusada e nada vai à Sofia", async () => {
    erroAoConferir = true;
    presenca = confirmado;
    await receber("1", {}, 500);
    erroAoConferir = false;
    const nomes = rpcCalls.map((c) => c.name);
    expect(nomes).not.toContain("persist_whatsapp_message_with_sofia_outbox");
    expect(nomes).not.toContain("brizu_confirmar_presenca");
  });

  describe("áudio recebido", () => {
    const audio = { message: { audioMessage: { mimetype: "audio/ogg" } } };
    const corpoGravado = () =>
      rpcCalls.find((c) => c.name === "persist_whatsapp_message_with_sofia_outbox")!.params.p_body;
    beforeEach(() => {
      mockShop = { id: "shop-1", ai_auto_reply_enabled: true };
      mensagemGravada = null;
    });

    it("mensagem nova, Sofia ligada e dentro do teto: transcreve antes de gravar", async () => {
      await receber("", audio);
      expect(transcrever).toHaveBeenCalledOnce();
      expect(corpoGravado()).toBe("🎙️ quero marcar um corte");
    });

    it.each([
      ["reentrega", () => (mensagemGravada = { id: "msg-1" })],
      ["Sofia desligada", () => (mockShop = { id: "shop-1", ai_auto_reply_enabled: false })],
      ["teto atingido", () => (dentroDoTeto = false)],
    ])(
      "%s: não paga transcrição, e a mensagem é gravada do mesmo jeito",
      async (_caso, preparar) => {
        preparar();
        await receber("", audio);
        expect(transcrever).not.toHaveBeenCalled();
        expect(chaveDaSofia()).toBe("evolution:dz23_shop1:ext-9");
        expect(corpoGravado()).not.toMatch(/quero marcar/);
      },
    );
  });

  it("repetida: sem Sofia e sem nova mensagem", async () => {
    presenca = { data: { resultado: "ja_confirmado" }, error: null };
    await receber("sim");
    expect(chaveDaSofia()).toBeNull();
    expect(enviar).not.toHaveBeenCalled();
  });

  it("quem gravou a presença responde, mesmo que outra entrega tenha persistido antes", async () => {
    presenca = confirmado;
    persistRpcResult = [{ ...persistRpcResult[0]!, message_inserted: false }];
    await receber("1");
    expect(enviar).toHaveBeenCalledOnce();
  });

  it("se guardar a mensagem falhar, o aviso já saiu e fica anotado", async () => {
    presenca = confirmado;
    persistRpcError = "banco fora";
    await expect(receber("1")).rejects.toThrow();
    expect(enviar).toHaveBeenCalledOnce();
    expect(saidas()).toHaveLength(1);
  });

  it("fuso ilegível não derruba o processamento da mensagem", async () => {
    presenca = { data: { ...confirmado.data, fuso: "Marte/Olimpo" }, error: null };
    await receber("1");
    expect(enviar).not.toHaveBeenCalled();
    expect(chaveDaSofia()).toBeNull();
  });

  it.each([
    ["o banco diz que não é confirmação", { data: { resultado: "nada" }, error: null }],
    ["a leitura falhou", { data: null, error: { message: "fora do ar" } }],
  ])("quando %s, a mensagem segue para a Sofia", async (_caso, resposta) => {
    presenca = resposta;
    await receber("1");
    expect(chaveDaSofia()).toBe("evolution:dz23_shop1:ext-9");
    expect(enviar).not.toHaveBeenCalled();
  });

  it("a regra da loja respondeu no lugar da Sofia: o webhook não chama a Sofia nem envia nada", async () => {
    persistRpcResult = [{ ...persistRpcResult[0]!, outbox_id: "envio-da-regra" }];
    await receber("qual o endereço?");
    expect(
      rpcCalls.filter((c) => /sofia_outbox|resposta_automatica|dispatch/.test(c.name)),
    ).toHaveLength(1);
    expect(sofiaCallCount).toBe(0);
    expect(enviar).not.toHaveBeenCalled();
    expect(saidas()).toEqual([]);
  });

  it.each(["1 hora de atraso", "oi"])("%j nem consulta a presença", async (texto) => {
    presenca = confirmado;
    await receber(texto);
    expect(rpcCalls.map((c) => c.name)).not.toContain("brizu_confirmar_presenca");
    expect(chaveDaSofia()).toBe("evolution:dz23_shop1:ext-9");
  });

  it("o código do link do horário sai antes de qualquer gravação (mensagem e fila da Sofia)", async () => {
    await receber("veja https://brizu.app/horario#t=SEGREDO_abc-123");
    const guardado = rpcCalls.find(
      (c) => c.name === "persist_whatsapp_message_with_sofia_outbox",
    )!.params;
    expect(guardado.p_body).toBe("veja https://brizu.app/horario#t=…");
    expect(guardado.p_sofia_payload).not.toBeNull();
    expect(JSON.stringify([rpcCalls, writeCalls, updateCalls])).not.toContain("SEGREDO");
  });

  it.each([
    ["mensagem comum", "meu nome é Fulano de Tal e meu CPF é 123.456.789-00"],
    ["pedido de atendente", "quero falar com um atendente, sou Fulano de Tal"],
  ])(
    "R64-C: %s não deixa cópia de texto, telefone nem nome nos registros técnicos nem no aviso",
    async (_nome, texto) => {
      await receber(texto, { pushName: "Fulano de Tal" });
      // toda gravação fora das duas tabelas da conversa, mais o que vai para a fila da Sofia
      const fila = rpcCalls
        .filter((c) => c.name === "persist_whatsapp_message_with_sofia_outbox")
        .map((c) => c.params.p_sofia_payload);
      const copias = JSON.stringify([
        writeCalls.filter(
          (c) => !["whatsapp_messages", "whatsapp_conversations"].includes(c.table),
        ),
        fila,
      ]);
      expect(copias).not.toContain("Fulano");
      expect(copias).not.toContain("123.456.789-00");
      expect(copias).not.toContain("5561999990000");
      expect(copias).not.toContain("atendente, sou");
      // e o registro do evento continua dizendo o quê e qual mensagem
      expect(copias).toContain("ext-9");
    },
  );

  it("'você é humano?' é pergunta: vai para a Sofia, sem chamar atendente", async () => {
    await receber("você é humano?");
    const guardado = rpcCalls.find(
      (c) => c.name === "persist_whatsapp_message_with_sofia_outbox",
    )!.params;
    expect(guardado.p_sofia_payload).not.toBeNull();
    expect(JSON.stringify(writeCalls)).not.toContain("chamando alguém");
  });

  it.each([
    ["em dia: confirma e chama a equipe", true, 1],
    ["vencido (20261124003395): chama a equipe e não promete atendente ao cliente", false, 0],
  ])("quero falar com atendente, com o plano %s", async (_caso, comPlano, respostas) => {
    planoComWhatsApp = comPlano;
    mensagemGravada = null; // mensagem nova: ainda não está guardada
    await receber("quero falar com um atendente");
    expect(rpcCalls.map((c) => c.name)).toContain("persist_whatsapp_message_with_sofia_outbox");
    // sem a chave, nem a Sofia nem a regra da loja respondem (20261124003645)
    expect(chaveDaSofia()).toBeNull();
    expect(enviar).toHaveBeenCalledTimes(respostas);
    expect(updateCalls).toContainEqual({
      table: "whatsapp_conversations",
      patch: expect.objectContaining({ human_requested: true }),
    });
  });

  const saiu = {
    data: { resultado: "registrado", loja: "Barbearia Azul" },
    error: null,
  };
  const aviso =
    "Pronto. Barbearia Azul não vai mais te mandar ofertas. Os avisos dos seus horários continuam.";

  describe("número bloqueado pelo estabelecimento", () => {
    beforeEach(() => {
      bloqueado = true;
    });
    afterEach(() => {
      bloqueado = false;
    });

    it.each(["quero marcar um corte", "quero falar com um atendente"])(
      "%s: a mensagem é guardada, sem Sofia, sem chamado e sem resposta automática",
      async (texto) => {
        await receber(texto);
        const gravada = rpcCalls.find(
          (c) => c.name === "persist_whatsapp_message_with_sofia_outbox",
        );
        expect(gravada!.params.p_body).toBe(texto);
        expect(chaveDaSofia()).toBeNull();
        expect(updateCalls.filter((u) => "human_requested" in u.patch)).toEqual([]);
        expect(writeCalls.filter((c) => c.table === "platform_notifications")).toEqual([]);
        expect(enviar).not.toHaveBeenCalled();
      },
    );

    it("SAIR continua valendo, e a presença do horário já marcado também", async () => {
      saida = saiu;
      await receber("Sair");
      expect(rpcCalls.map((c) => c.name)).toContain("brizu_sair_das_ofertas");
      presenca = confirmado;
      await receber("1");
      expect(rpcCalls.map((c) => c.name)).toContain("brizu_confirmar_presenca");
    });

    it.each([true, null])("áudio não é transcrito (bloqueado = %s)", async (valor) => {
      bloqueado = valor;
      mockShop = { id: "shop-1", ai_auto_reply_enabled: true };
      mensagemGravada = null;
      await receber("", { message: { audioMessage: { mimetype: "audio/ogg" } } });
      expect(transcrever).not.toHaveBeenCalled();
      expect(chaveDaSofia()).toBe(valor ? null : "evolution:dz23_shop1:ext-9");
    });
  });

  it("SAIR: registra a recusa, confirma uma vez e não chama a Sofia", async () => {
    saida = saiu;
    enviarPeloHub.mockClear();
    await receber("Sair!");
    expect(rpcCalls.find((c) => c.name === "brizu_sair_das_ofertas")).toEqual({
      name: "brizu_sair_das_ofertas",
      params: { _shop_id: "shop-1", _telefone: "5561999990000" },
    });
    expect(chaveDaSofia()).toBeNull();
    expect(enviarPeloHub.mock.calls).toEqual([
      [
        {
          shopId: "shop-1",
          to: "5561999990000",
          text: aviso,
          externalId: "sair:ext-9",
          finalidade: { tipo: "resposta" },
        },
      ],
    ]);
    expect(writeCalls).toContainEqual({
      table: "whatsapp_messages",
      op: "upsert",
      row: expect.objectContaining({ body: aviso, status: "sent", direction: "outbound" }),
    });
    expect(writeCalls).toContainEqual({
      table: "whatsapp_message_logs",
      op: "insert",
      row: expect.objectContaining({ kind: "marketing:opt_out" }),
    });
  });

  it("SAIR que o banco não gravou: a equipe vê, não diz que saiu e pede reentrega", async () => {
    saida = { data: null, error: { message: "fora do ar" } };
    enviarPeloHub.mockClear();
    await receber("parar", {}, 500);
    expect(chaveDaSofia()).toBeNull();
    expect(writeCalls).toContainEqual({
      table: "whatsapp_message_logs",
      op: "insert",
      row: expect.objectContaining({ kind: "marketing:opt_out_falhou", level: "error" }),
    });
    expect(enviarPeloHub).not.toHaveBeenCalled();
  });

  it.each(["não quero", "cancelar", "quero sair mais cedo"])(
    "%j não é pedido de saída",
    async (texto) => {
      saida = saiu;
      await receber(texto);
      expect(rpcCalls.map((c) => c.name)).not.toContain("brizu_sair_das_ofertas");
      expect(chaveDaSofia()).toBe("evolution:dz23_shop1:ext-9");
    },
  );

  it("SAIR mandado pela própria loja não revoga nada", async () => {
    saida = saiu;
    await receber("sair", {
      key: { id: "ext-9", remoteJid: "5561999990000@s.whatsapp.net", fromMe: true },
    });
    expect(rpcCalls.map((c) => c.name)).not.toContain("brizu_sair_das_ofertas");
  });

  it("mensagem da própria loja não confirma nada", async () => {
    presenca = confirmado;
    await receber("1", {
      key: { id: "ext-9", remoteJid: "5561999990000@s.whatsapp.net", fromMe: true },
    });
    expect(rpcCalls.map((c) => c.name)).not.toContain("brizu_confirmar_presenca");
  });

  it("rejeita request sem assinatura/apikey válida com 401", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: "wrong-secret" },
      body: JSON.stringify({ event: "messages.upsert", data: {} }),
    });

    const res = await handler({ request, params: { instanceId: "dz23_shop1" } });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
  });

  it.each([
    ["do mesmo tamanho, um caractere diferente", "test-evolution-secreX"],
    ["mais curto", "test-evolution"],
    ["mais longo", "test-evolution-secret-e-mais"],
    ["prefixo do verdadeiro", "test-evolution-secre"],
  ])("segredo %s: 401, e a recusa é anotada", async (_nome, errado) => {
    expect(errado).not.toBe(mockSecret);
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: errado },
      body: JSON.stringify({ event: "messages.upsert", data: {} }),
    });
    const res = await handler({ request, params: { instanceId: "dz23_shop1" } });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
    // a recusa é anotada, sem o segredo, e NADA mais é gravado (nem mensagem, nem fila)
    expect(writeCalls).toEqual([
      {
        table: "whatsapp_message_logs",
        op: "insert",
        row: expect.objectContaining({
          kind: "webhook:unauthorized",
          payload: { reason: "invalid_secret", signature_header: "present" },
        }),
      },
    ]);
    expect(JSON.stringify(writeCalls)).not.toContain(errado);
    expect(JSON.stringify(writeCalls)).not.toContain(mockSecret);
    expect(rpcCalls).toEqual([]);

    // a próxima recusa da mesma hora é só contada
    writeCalls.length = 0;
    recusaJaAnotada = true;
    const outra = await handler({
      request: new Request(request.url, {
        method: "POST",
        headers: { "content-type": "application/json", apikey: errado },
        body: "{}",
      }),
      params: { instanceId: "inst-A" },
    }).finally(() => (recusaJaAnotada = false));
    expect(outra.status).toBe(401);
    expect(writeCalls).toEqual([]);
  });

  it.each(["open", "close", "connecting"])(
    "connection.update (%s) é só observado: não grava status na loja (sem generation, poderia regredir)",
    async (estadoConexao) => {
      const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
      const handler = (
        mod.Route.options as unknown as {
          server: {
            handlers: {
              POST: (ctx: {
                request: Request;
                params: { instanceId: string };
              }) => Promise<Response>;
            };
          };
        }
      ).server.handlers.POST;
      const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
        method: "POST",
        headers: { "content-type": "application/json", apikey: mockSecret },
        body: JSON.stringify({
          event: "connection.update",
          instance: "dz23_shop1",
          apikey: mockSecret,
          data: { state: estadoConexao },
        }),
      });
      const { logger } = await import("@/lib/infra/logger");
      const info = vi.spyOn(logger, "info");
      const response = await handler({ request, params: { instanceId: "dz23_shop1" } });
      expect(response.status).toBe(200);
      // positivo: o evento foi reconhecido e observado (não descartado cedo)
      expect(info).toHaveBeenCalledWith("[evolution-webhook] connection.update observado", {
        shopId: "shop-1",
        state: estadoConexao,
      });
      // nenhuma escrita: nem update, nem insert/upsert, nem RPC de persistência
      expect(updateCalls).toEqual([]);
      // a única escrita é o registro de recebimento (log); nada em shops nem status
      expect(new Set(writeCalls.map((c) => c.table))).toEqual(new Set(["whatsapp_message_logs"]));
      expect(JSON.stringify(writeCalls)).not.toContain("whatsapp_status");
      // o evento não persiste nada por função do banco: só pergunta se a loja pede a confirmação do número (3448)
      expect(rpcCalls.map((c) => c.name)).toEqual(
        estadoConexao === "connecting" ? [] : ["brizu_conexao_da_prova"],
      );
    },
  );

  it("messages.delete apaga a mensagem daquele estabelecimento pelo id do WhatsApp", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.delete",
        instance: "dz23_shop1",
        apikey: mockSecret,
        // o formato da Evolution v2: a chave da mensagem solta em data
        data: {
          id: "ext-apagada",
          remoteJid: "5511999999999@s.whatsapp.net",
          fromMe: false,
          status: "DELETED",
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    expect(response.status).toBe(200);
    expect(rpcCalls).toContainEqual({
      name: "brizu_apagar_mensagem_para_todos",
      params: { _shop_id: "shop-1", _external_id: "ext-apagada" },
    });
  });

  it("messages.delete sem o id da mensagem avisa no registro e não apaga nada", async () => {
    const { logger } = await import("@/lib/infra/logger");
    const warn = vi.spyOn(logger, "warn");
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.delete",
        instance: "dz23_shop1",
        apikey: mockSecret,
        data: { remoteJid: "5511999999999@s.whatsapp.net", fromMe: false, status: "DELETED" },
      }),
    });

    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    // reenviar o mesmo corpo não traria o id: responde 200 e deixa o aviso
    expect(response.status).toBe(200);
    expect(rpcCalls).toEqual([]);
    expect(warn).toHaveBeenCalledWith("[evolution-webhook] messages.delete sem id da mensagem", {
      shopId: "shop-1",
    });
  });

  it("atualiza entrega quando a Evolution envia keyId no payload real de messages.update", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.update",
        instance: "dz23_shop1",
        apikey: mockSecret,
        data: {
          keyId: "provider-message-1",
          messageId: "provider-message-1",
          remoteJid: "5511999999999@s.whatsapp.net",
          status: "DELIVERY_ACK",
          instanceId: "dz23_shop1",
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    expect(response.status).toBe(200);
    expect(updateCalls).toContainEqual({
      table: "whatsapp_messages",
      patch: expect.objectContaining({ status: "delivered" }),
    });
    expect(eqCalls).toContainEqual({
      table: "whatsapp_messages",
      column: "external_id",
      value: "provider-message-1",
    });
  });

  it("enfileira payload tenant-scoped sem despachar Sofia dentro do webhook", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("{}", { status: 202 }));
    vi.stubGlobal("fetch", fetcher);
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.upsert",
        instance: "dz23_shop1",
        data: {
          messages: [
            {
              key: {
                id: "central-ext-1",
                remoteJid: "5511999999999@s.whatsapp.net",
                fromMe: false,
              },
              pushName: "Cliente Central",
              message: { conversation: "oi Sofia central" },
            },
          ],
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    expect(response.status).toBe(200);
    expect(fetcher).not.toHaveBeenCalled();
    expect(sofiaCallCount).toBe(0);
    expect(rpcCalls).toContainEqual({
      name: "persist_whatsapp_message_with_sofia_outbox",
      params: expect.objectContaining({
        p_shop_id: "shop-1",
        p_conversation_id: "conv-1",
        p_sofia_idempotency_key: "evolution:dz23_shop1:central-ext-1",
        p_sofia_payload: expect.objectContaining({
          event: "messages.upsert",
          instance: "dz23_shop1",
        }),
      }),
    });
  });

  // a confirmação da Sofia (20261124003350) só vale com esta lista: vazia = não citou
  it.each([
    ["sem citar", { message: { conversation: "sim" } }, []],
    [
      "citando outra mensagem",
      {
        message: {
          extendedTextMessage: { text: "sim", contextInfo: { stanzaId: "EXT-ANTIGA" } },
        },
      },
      [{ stanzaId: "EXT-ANTIGA" }],
    ],
    [
      "áudio citando",
      { message: { audioMessage: { url: "x", contextInfo: { stanzaId: "EXT-ANTIGA" } } } },
      [{ stanzaId: "EXT-ANTIGA" }],
    ],
    [
      "id fora do formato",
      {
        message: { extendedTextMessage: { text: "sim", contextInfo: { stanzaId: "Fulano de T" } } },
      },
      [{ stanzaId: "invalido" }],
    ],
  ])("a fila da Sofia guarda os ids citados: %s", async (_caso, extra, citadas) => {
    await receber("sim", extra);
    const { params } = rpcCalls.find(
      (c) => c.name === "persist_whatsapp_message_with_sofia_outbox",
    )!;
    expect(params.p_sofia_payload).toEqual({
      event: "messages.upsert",
      instance: "dz23_shop1",
      data: { key: { id: "ext-9" } },
      citadas,
    });
  });

  it("persiste todas as mensagens do lote e enfileira só a última por conversa", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.upsert",
        instance: "dz23_shop1",
        data: {
          messages: [
            {
              key: { id: "batch-1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
              message: { conversation: "primeira parte" },
            },
            {
              key: { id: "batch-2", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
              message: { conversation: "segunda parte" },
            },
          ],
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });
    const persists = rpcCalls.filter(
      (call) => call.name === "persist_whatsapp_message_with_sofia_outbox",
    );

    expect(response.status).toBe(200);
    expect(persists).toHaveLength(2);
    expect(persists[0]?.params).toMatchObject({
      p_external_id: "batch-1",
      p_sofia_idempotency_key: null,
      p_sofia_payload: null,
    });
    expect(persists[1]?.params).toMatchObject({
      p_external_id: "batch-2",
      p_sofia_idempotency_key: "evolution:dz23_shop1:batch-2",
      p_sofia_payload: expect.objectContaining({ event: "messages.upsert" }),
    });
  });

  it("falha fechado com 500 quando a persistência transacional falha", async () => {
    persistRpcError = "database unavailable";
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: JSON.stringify({
        event: "messages.upsert",
        data: {
          messages: [
            {
              key: { id: "ext-db-fail", remoteJid: "5511999999999@s.whatsapp.net" },
              message: { conversation: "oi" },
            },
          ],
        },
      }),
    });

    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Internal Server Error");
  });

  it("rejeita JSON malformado com 400", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;
    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json", apikey: mockSecret },
      body: "{",
    });

    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Bad Request");
  });

  it("não revela se uma instância desconhecida existe", async () => {
    mockShop = null;
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/unknown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "messages.upsert", data: {} }),
    });

    const res = await handler({ request, params: { instanceId: "unknown" } });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
  });

  it("rejeita por content-length um payload acima do limite antes de consultar o tenant", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(mod.EVOLUTION_WEBHOOK_MAX_BYTES + 1),
      },
      body: "{}",
    });
    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    expect(response.status).toBe(413);
    expect(await response.text()).toBe("Payload Too Large");
  });

  it("rejeita payload real acima do limite mesmo sem content-length confiável", async () => {
    const mod = await import("@/routes/api/public/evolution-webhook/$instanceId");
    const handler = (
      mod.Route.options as unknown as {
        server: {
          handlers: {
            POST: (ctx: { request: Request; params: { instanceId: string } }) => Promise<Response>;
          };
        };
      }
    ).server.handlers.POST;

    const request = new Request("http://localhost/api/public/evolution-webhook/dz23_shop1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(mod.EVOLUTION_WEBHOOK_MAX_BYTES + 1),
    });
    const response = await handler({ request, params: { instanceId: "dz23_shop1" } });

    expect(response.status).toBe(413);
    expect(await response.text()).toBe("Payload Too Large");
  });

  describe("confirmação do número pedida pela página (3448)", () => {
    const TEXTO = "Quero confirmar meu telefone para marcar em Espaço Pessoa. Código: BZ-ABCD2345";
    const recebidas = () => rpcCalls.filter((c) => c.name === "brizu_receber_prova_do_numero");
    afterEach(() => {
      prova = null;
      aConferir = false;
    });

    it("fica guardada na conversa, sem Sofia, sem chamar a equipe e sem contar como resposta", async () => {
      prova = "confirmada";
      aConferir = true;
      await receber(TEXTO);
      expect(recebidas()[0]!.params).toEqual({
        _shop_id: "shop-1",
        _texto: TEXTO,
        _telefone: "5561999990000",
      });
      expect(chaveDaSofia()).toBeNull();
      expect(enviar).not.toHaveBeenCalled();
      expect(updateCalls.some((c) => "human_requested" in c.patch)).toBe(false);
      expect(rpcCalls.some((c) => c.name === "brizu_resposta_a_conferir")).toBe(false);
    });

    it("código que ninguém pediu segue como mensagem comum", async () => {
      await receber("meu cupom é BZ-ABCD2345");
      expect(recebidas()).toHaveLength(1);
      expect(chaveDaSofia()).not.toBeNull();
    });

    it("sem o número de quem mandou: o banco fica sabendo, e nenhuma conversa é criada", async () => {
      prova = "sem_numero";
      await receber(TEXTO, { key: { id: "ext-lid", remoteJid: "123456789@lid", fromMe: false } });
      expect(recebidas()[0]!.params._telefone).toBeNull();
      // só o registro de que o provedor chamou
      expect(new Set(writeCalls.map((c) => c.table))).toEqual(new Set(["whatsapp_message_logs"]));
      expect(rpcCalls.some((c) => c.name.startsWith("persist_whatsapp_message"))).toBe(false);
    });
  });
});
