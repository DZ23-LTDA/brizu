/**
 * Em 27/12/2026, os modelos padrão da Sofia já tinham sido desligados pelos provedores e nenhum teste percebeu.
 * Aqui: nenhum modelo desligado no código, os parâmetros que os novos exigem e o que acontece quando um deles sai do ar.
 */
import { readdirSync, readFileSync } from "node:fs";
import { generateText, jsonSchema, stepCountIs, streamText, tool, type JSONSchema7 } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { somarConsumo } from "@/lib/sofia/registro-de-uso-de-ia.server";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

const OPENAI = "https://developers.openai.com/api/docs/deprecations";
const GOOGLE = "https://aistudio.google.com/docs/deprecations";
const GROQ = "https://console.groq.com/docs/deprecations";
const DEEPSEEK = "https://api-docs.deepseek.com/updates";
const LOVABLE = "https://docs.lovable.dev/features/ai-deprecated-models";
/**
 * Já desligados na consulta de 27/12/2026. Quem ainda tem data futura fica no roteiro de deploy (item 0.9), não aqui:
 * um teste preso ao calendário ficaria vermelho sozinho.
 */
const DESLIGADOS: Array<[modelo: string, desligadoEm: string, fonte: string]> = [
  ["gpt-4.1-nano", "2026-10-23", OPENAI],
  ["gpt-image-1", "2026-10-23", OPENAI],
  ["gemini-2.0-flash", "2026-06-01", GOOGLE],
  ["gemini-2.0-flash-lite", "2026-06-01", GOOGLE],
  ["gemini-2.5-flash", "2026-12-01", GOOGLE],
  ["gemini-2.5-pro", "2026-12-01", GOOGLE],
  ["gemini-2.5-flash-image-preview", "2026-01-15", GOOGLE],
  ["gemini-3-pro-image-preview", "2026-06-25", GOOGLE],
  ["gemini-3.1-flash-image-preview", "2026-06-25", GOOGLE],
  ["gemini-3.1-flash-lite-preview", "2026-05-25", GOOGLE],
  ["llama-3.3-70b-versatile", "2026-08-16", GROQ],
  ["llama-3.1-8b-instant", "2026-08-16", GROQ],
  ["deepseek-chat", "2026-07-24", DEEPSEEK],
  ["deepseek-reasoner", "2026-07-24", DEEPSEEK],
  ["google/gemini-2.5-flash-lite", "2026-10-20", LOVABLE],
  ["google/gemini-3.6-flash", "2026-11-19", LOVABLE],
];

const citaModelo = (texto: string, modelo: string) =>
  new RegExp(
    `(?<![\\w.-])${modelo.replaceAll(".", "\\.")}(?:-\\d{4}-\\d{2}-\\d{2})?(?![\\w-]|\\.\\d)`,
  ).test(texto);

it("nenhum modelo desligado no código do servidor nem no .env.example", () => {
  const arquivos = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => `src/${f}`);
  const achados = [...arquivos, ".env.example"].flatMap((f) => {
    const texto = readFileSync(f, "utf8");
    return DESLIGADOS.filter(([modelo]) => citaModelo(texto, modelo)).map(
      ([modelo, dia, fonte]) => `${f}: ${modelo} saiu em ${dia} (${fonte})`,
    );
  });
  expect(achados).toEqual([]);
});

it("a busca reconhece o desligado e não confunde com o vizinho", () => {
  expect(citaModelo('fast: "gemini-2.0-flash-lite"', "gemini-2.0-flash-lite")).toBe(true);
  expect(citaModelo('fast: "gemini-2.0-flash-lite"', "gemini-2.0-flash")).toBe(false);
  expect(citaModelo('"google/gemini-2.5-pro"', "gemini-2.5-pro")).toBe(true);
  expect(citaModelo('"gpt-image-2.5-flare"', "gpt-image-1")).toBe(false);
  expect(citaModelo("gpt-4.1-nano-2025-04-14", "gpt-4.1-nano")).toBe(true);
});

type Corpo = Record<string, unknown> & { model: string; messages: Array<Record<string, unknown>> };
let corpos: Corpo[];
/** Responde cada pedido, na ordem; o último vale para os que sobrarem. */
function provedor(...respostas: Array<(corpo: Corpo) => Response>) {
  corpos = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    const corpo = JSON.parse(String(init.body)) as Corpo;
    corpos.push(corpo);
    return respostas[Math.min(corpos.length, respostas.length) - 1]!(corpo);
  });
}
const json = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const texto = (content: string) => () =>
  json(200, { choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
const eventos = (delta: unknown, finish_reason: string) =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
const fluxo = (content: string) => () => eventos({ role: "assistant", content }, "stop");
const semModelo =
  (status = 404, code = "model_not_found") =>
  () =>
    json(status, { error: { code, message: "moro na rua tal" } });

let roteador: typeof import("@/lib/sofia/ai/ai-router.server");
const avisos = () => estado.sb!.tabelas.platform_notifications!;

beforeEach(async () => {
  for (const n of [
    "GOOGLE_API_KEY",
    "LOVABLE_API_KEY",
    "OLLAMA_OPENAI_BASE_URL",
    "AI_ENABLE_FALLBACKS",
    "AI_PRIMARY_PROVIDER",
    "OPENAI_MODEL_FAST",
    "OPENAI_MODEL_PRIMARY",
    "GEMINI_MODEL_FAST",
    "GEMINI_MODEL_PRIMARY",
  ])
    vi.stubEnv(n, undefined);
  for (const n of ["OPENAI_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "DEEPSEEK_API_KEY"])
    vi.stubEnv(n, "chave-de-teste");
  vi.stubEnv("AI_FALLBACK_PROVIDERS", "openai,gemini,groq,deepseek");
  estado.sb = makeSupabaseMock({ ai_usage_logs: [], platform_notifications: [] }, { gravar: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
  // os avisos já dados no dia vivem no módulo
  vi.resetModules();
  roteador = await import("@/lib/sofia/ai/ai-router.server");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ["openai", "fast", { max_completion_tokens: 220, reasoning_effort: "none", store: false }],
  ["openai", "primary", { max_completion_tokens: 220, reasoning_effort: "none", store: false }],
  ["gemini", "fast", { max_tokens: 220 }],
  ["gemini", "primary", { max_tokens: 220, reasoning_effort: "low" }],
  ["groq", "fast", { max_completion_tokens: 220, reasoning_effort: "low" }],
  ["deepseek", "fast", { max_tokens: 220, thinking: { type: "disabled" } }],
] as const)("%s (%s): só os parâmetros que o modelo aceita", async (id, tarefa, esperado) => {
  provedor(texto("oi"));
  const { model } = roteador.getModelForTask(tarefa, id);
  await generateText({ model, prompt: "oi", maxOutputTokens: 220 });
  const { model: _modelo, messages: _mensagens, ...parametros } = corpos[0]!;
  expect(parametros).toEqual(esperado);
});

it("modelo trocado por variável vai sem o ajuste do padrão", async () => {
  vi.stubEnv("OPENAI_MODEL_FAST", "gpt-meu");
  provedor(texto("oi"));
  await generateText({ model: roteador.getModelForTask("fast", "openai").model, prompt: "oi" });
  expect(corpos[0]).toMatchObject({ model: "gpt-meu" });
  expect(corpos[0]).not.toHaveProperty("reasoning_effort");
});

/**
 * Exemplo "Functions" da referência oficial, com a gpt-6-luna:
 * https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
 */
it("OpenAI: o pedido com ferramenta e o segundo passo são os da documentação", async () => {
  const parameters: JSONSchema7 = {
    type: "object",
    properties: {
      location: { type: "string", description: "The city and state, e.g. San Francisco, CA" },
      unit: { type: "string", enum: ["celsius", "fahrenheit"] },
    },
    required: ["location"],
  };
  const pedidoDaDocumentacao = {
    model: "gpt-6-luna",
    messages: [{ role: "user", content: "What is the weather like in Boston today?" }],
    tools: [
      {
        type: "function",
        function: {
          name: "get_current_weather",
          description: "Get the current weather in a given location",
          parameters,
        },
      },
    ],
    tool_choice: "auto",
    reasoning_effort: "none",
  };
  const chamada = {
    id: "call_abc123",
    type: "function",
    function: { name: "get_current_weather", arguments: '{"location":"Boston, MA"}' },
  };
  provedor(
    () =>
      json(200, {
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: null, tool_calls: [chamada] },
            finish_reason: "tool_calls",
          },
        ],
      }),
    texto("22 graus"),
  );
  await generateText({
    model: roteador.getModelForTask("fast", "openai").model,
    prompt: "What is the weather like in Boston today?",
    tools: {
      get_current_weather: tool({
        description: "Get the current weather in a given location",
        inputSchema: jsonSchema(parameters),
        execute: async () => ({ temperature: 22 }),
      }),
    },
    stopWhen: stepCountIs(3),
  });
  // só o que é nosso a mais: não guardar a conversa
  expect(corpos).toEqual([
    { ...pedidoDaDocumentacao, store: false },
    {
      ...pedidoDaDocumentacao,
      store: false,
      messages: [
        ...pedidoDaDocumentacao.messages,
        { role: "assistant", content: null, tool_calls: [chamada] },
        { role: "tool", tool_call_id: "call_abc123", content: '{"temperature":22}' },
      ],
    },
  ]);
});

/**
 * Exemplo de chamadas em sequência, no formato da OpenAI, da documentação do Google:
 * https://docs.cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures
 * Duas diferenças nossas: o papel vai como "assistant" (a página usa os dois) e o resultado vai sem o campo "name".
 */
describe("Gemini 3: duas ferramentas em sequência, como na documentação", () => {
  const pergunta = "Check flight status for AA100 and book a taxi 2 hours before if delayed.";
  const chamada = (n: 1 | 2, name: string, args: string, assinatura: string) => ({
    id: `function-call-${n}`,
    type: "function",
    function: { name, arguments: args },
    extra_content: { google: { thought_signature: assinatura } },
  });
  const voo = chamada(1, "check_flight", '{"flight":"AA100"}', "<SIGNATURE_A>");
  const taxi = chamada(2, "book_taxi", '{"time":"10 AM"}', "<SIGNATURE_B>");
  const inputSchema = jsonSchema({ type: "object" });
  const tools = {
    check_flight: tool({
      inputSchema,
      execute: async () => ({ status: "delayed", departure_time: "12 PM" }),
    }),
    book_taxi: tool({ inputSchema, execute: async () => ({ booking_status: "success" }) }),
  };
  const passo1 = [
    { role: "user", content: pergunta },
    { role: "assistant", content: null, tool_calls: [voo] },
    {
      role: "tool",
      tool_call_id: "function-call-1",
      content: '{"status":"delayed","departure_time":"12 PM"}',
    },
  ];
  const passo2 = [
    ...passo1,
    { role: "assistant", content: null, tool_calls: [taxi] },
    { role: "tool", tool_call_id: "function-call-2", content: '{"booking_status":"success"}' },
  ];
  const conferir = () => {
    expect(corpos.map((c) => c.messages)).toEqual([passo1.slice(0, 1), passo1, passo2]);
    expect(corpos.map((c) => c.model)).toEqual(Array(3).fill("gemini-3.5-flash-lite"));
  };
  const pedido = () => ({
    model: roteador.getModelForTask("fast", "gemini").model,
    prompt: pergunta,
    tools,
    stopWhen: stepCountIs(5),
  });

  it("resposta inteira (WhatsApp)", async () => {
    const chamar = (c: typeof voo) => () =>
      json(200, {
        choices: [{ message: { role: "assistant", tool_calls: [c] }, finish_reason: "tool_calls" }],
      });
    provedor(chamar(voo), chamar(taxi), texto("pronto"));
    expect((await generateText(pedido())).text).toBe("pronto");
    conferir();
  });

  it("resposta em partes (chat do painel)", async () => {
    const chamar = (c: typeof voo) => () =>
      eventos({ role: "assistant", tool_calls: [{ index: 0, ...c }] }, "tool_calls");
    provedor(chamar(voo), chamar(taxi), fluxo("pronto"));
    expect(await streamText(pedido()).text).toBe("pronto");
    conferir();
  });
});

it("aiChat: modelo desligado passa para a reserva e avisa a super administração, sem a conversa", async () => {
  provedor(semModelo(), texto("oi"));
  const res = await roteador.aiChat({ task: "fast", messages: [{ role: "user", content: "oi" }] });
  expect(res).toMatchObject({ ok: true, provider: "gemini", fallbackFrom: "openai" });
  expect(avisos()).toEqual([
    expect.objectContaining({
      kind: "ia.modelo_indisponivel",
      severity: "critical",
      message: expect.stringContaining("openai recusou o modelo gpt-6-luna"),
    }),
  ]);
  // sem estabelecimento de origem: só a super administração lê
  expect(avisos()[0]?.source_shop_id ?? null).toBeNull();
  expect(JSON.stringify(avisos())).not.toContain("rua tal");
  // um 404 também é nome errado, chave sem acesso ou endereço errado: o aviso não afirma que foi desligado
  expect(avisos()[0]?.message).not.toMatch(/deslig|fora do ar/);
  expect(avisos()[0]?.message).toMatch(/nome do modelo.*ainda oferece.*chave.*endereço/);
});

it("chat do painel: modelo desligado passa para a reserva, e o uso sai no nome de quem respondeu", async () => {
  provedor(semModelo(), fluxo("oi"));
  const escolhido = roteador.getModelForTask("primary");
  const { textStream } = streamText({ model: escolhido.model, prompt: "oi" });
  let recebido = "";
  for await (const parte of textStream) recebido += parte;
  expect(recebido).toBe("oi");
  expect(escolhido).toMatchObject({ providerId: "gemini", modelId: "gemini-3.6-flash" });
  expect(avisos()).toHaveLength(1);
});

/** Total maior que entrada + saída: o raciocínio, cobrado como saída, ficou de fora de completion_tokens. */
describe("consumo do Gemini com o raciocínio só no total", () => {
  const usage = { prompt_tokens: 62, completion_tokens: 171, total_tokens: 530 };

  it("resposta em partes: o pedido pede o consumo, e a saída gravável inclui o raciocínio", async () => {
    // o consumo vem num pedaço próprio, no fim e sem choices:
    // https://developers.openai.com/api/docs/api-reference/chat/create (stream_options.include_usage)
    const pedacos = [
      { choices: [{ delta: { role: "assistant", content: "oi" }, finish_reason: "stop" }] },
      { choices: [], usage },
    ];
    provedor(
      () =>
        new Response(
          pedacos.map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n",
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    const { consumo, onStepFinish } = somarConsumo();
    const { model } = roteador.getModelForTask("fast", "gemini");
    expect(await streamText({ model, prompt: "oi", onStepFinish }).text).toBe("oi");
    expect(corpos[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(consumo).toMatchObject({ promptTokens: 62, completionTokens: 468, totalTokens: 530 });
  });

  it("aiChat grava a saída com o raciocínio", async () => {
    vi.stubEnv("AI_PRIMARY_PROVIDER", "gemini");
    provedor(() => json(200, { choices: [{ message: { content: "oi" } }], usage }));
    await roteador.aiChat({ task: "fast", messages: [{ role: "user", content: "oi" }] });
    expect(estado.sb!.tabelas.ai_usage_logs).toEqual([
      expect.objectContaining({ prompt_tokens: 62, completion_tokens: 468, total_tokens: 530 }),
    ]);
  });
});

it("a reserva Gemini assume depois de uma ferramenta: não repete a ação e a chamada alheia vai com o valor previsto", async () => {
  const chamada = (id: string) => ({
    id,
    type: "function",
    function: { name: "agenda", arguments: "{}" },
  });
  provedor(
    () =>
      json(200, {
        choices: [
          {
            message: { role: "assistant", tool_calls: [chamada("c1"), chamada("c2")] },
            finish_reason: "tool_calls",
          },
        ],
      }),
    semModelo(),
    texto("tem às 10h"),
  );
  const execute = vi.fn(async () => "10h");
  const { text } = await generateText({
    model: roteador.getModelForTask("primary").model,
    prompt: "tem horário?",
    tools: { agenda: tool({ inputSchema: jsonSchema({ type: "object" }), execute }) },
    stopWhen: stepCountIs(3),
  });
  expect(text).toBe("tem às 10h");
  expect(execute).toHaveBeenCalledTimes(2);
  const chamadas = corpos.map((c) => c.messages.find((m) => m.role === "assistant")?.tool_calls);
  // à OpenAI, sem o campo do Google
  expect(chamadas[1]).toEqual([chamada("c1"), chamada("c2")]);
  const extra_content = { google: { thought_signature: "skip_thought_signature_validator" } };
  expect(chamadas[2]).toEqual([{ ...chamada("c1"), extra_content }, chamada("c2")]);
  expect(corpos[2]!.messages.filter((m) => m.role === "tool")).toHaveLength(2);
});

it("WhatsApp: com o provedor pedido pelo nome, avisa e devolve o erro para quem percorre a cadeia", async () => {
  provedor(semModelo());
  const { model } = roteador.getModelForTask("fast", "openai");
  await expect(generateText({ model, prompt: "oi" })).rejects.toMatchObject({ statusCode: 404 });
  expect(corpos).toHaveLength(1);
  expect(avisos()).toHaveLength(1);
});

it("um aviso por dia e por modelo; no dia seguinte, avisa de novo", async () => {
  provedor(semModelo());
  const pedir = () => roteador.aiChat({ messages: [{ role: "user", content: "oi" }] });
  vi.useFakeTimers({ now: new Date("2027-01-14T15:00:00Z"), toFake: ["Date"] });
  await pedir();
  await pedir();
  // um por provedor da cadeia
  expect(avisos()).toHaveLength(4);
  vi.setSystemTime(new Date("2027-01-15T15:00:00Z"));
  await pedir();
  expect(avisos()).toHaveLength(8);
});

it("aviso que não pôde ser gravado não derruba a reserva e é tentado de novo", async () => {
  const chamadas = () => estado.sb!.chamadas.filter((c) => c.tabela === "platform_notifications");
  estado.sb = makeSupabaseMock(
    { ai_usage_logs: [], platform_notifications: [] },
    { gravar: true, erros: { "platform_notifications.upsert": { message: "fora do ar" } } },
  );
  provedor(semModelo(), texto("oi"), semModelo(), texto("oi"));
  for (let i = 0; i < 2; i++)
    expect(await roteador.aiChat({ messages: [{ role: "user", content: "oi" }] })).toMatchObject({
      ok: true,
      provider: "gemini",
    });
  expect(chamadas()).toHaveLength(2);
});

it.each([
  [404, "", true],
  [410, "", true],
  [400, '{"error":{"code":"model_decommissioned"}}', true],
  [400, '{"error":{"message":"Model Not Exist"}}', true],
  [403, '{"error":{"code":"model_not_found"}}', true],
  [400, '{"error":{"message":"Unsupported parameter: max_tokens"}}', false],
  [401, '{"error":{"code":"invalid_api_key"}}', false],
  [429, '{"error":{"code":"rate_limit_exceeded"}}', false],
  [500, "", false],
])("recusa %s %s: é do modelo? %s", async (status, corpo, esperado) => {
  const { modeloIndisponivel } = await import("@/lib/sofia/ai/modelo-indisponivel.server");
  expect(modeloIndisponivel(status, corpo)).toBe(esperado);
});
