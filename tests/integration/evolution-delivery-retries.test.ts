import { afterEach, beforeEach, expect, it, vi } from "vitest";
const log = vi.hoisted(() => vi.fn());
const fence = vi.hoisted(() => ({
  capture: vi.fn(async () => ({
    generation: 7,
    instanceName: "qa-only",
    status: "connected" as const,
    desiredState: "present" as const,
    leaseActive: false,
  })),
  apply: vi.fn(async (_shopId: string, _snapshot: unknown, status: string) => ({
    applied: true,
    reason: undefined as string | undefined,
    status,
    instanceName: "qa-only" as string | null,
    generation: 7,
  })),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: log, warn: vi.fn() } }));
// Mock único do Supabase em modo estrito (correção 11), sem tabelas: o envio
// não lê o banco (o estado da instância vem da cerca de status, simulada acima);
// qualquer acesso direto falharia e o afterEach confere que nada foi chamado.
const banco = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  banco.sb = makeSupabaseMock({}, { gravar: true, rpc: { brizu_numero_recebe: () => true } });
  return { supabaseAdmin: banco.sb };
});
vi.mock("@/lib/atendimento/evolution-status-fence.server", () => ({
  captureEvolutionStatusSnapshot: fence.capture,
  applyEvolutionStatusSnapshot: fence.apply,
}));
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import {
  EvolutionApiError,
  getConnectionState,
  sendMediaForShop,
  sendTextForShop,
} from "@/lib/atendimento/evolution.server";

const openResponse = () => new Response(JSON.stringify({ state: "open" }), { status: 200 });
beforeEach(() => {
  vi.stubEnv("EVOLUTION_API_URL", "https://provider.example.invalid");
  vi.stubEnv("EVOLUTION_API_KEY", "synthetic-test-only");
  log.mockClear();
  fence.capture.mockClear();
  fence.apply.mockClear();
  fence.apply.mockImplementation(async (_shopId: string, _snapshot: unknown, status: string) => ({
    applied: true,
    reason: undefined,
    status,
    instanceName: "qa-only",
    generation: 7,
  }));
});
afterEach(() => {
  try {
    // a única consulta do envio é a do portão: o número ainda é da pessoa? (3447)
    expect(banco.sb?.chamadas ?? []).toEqual([]);
    expect((banco.sb?.chamadasRpc ?? []).filter((c) => c.nome !== "brizu_numero_recebe")).toEqual(
      [],
    );
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
it("performs one POST only when job retries are disabled and sanitizes failure", async () => {
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/instance/connectionState/")) return openResponse();
    throw new Error("sensitive-provider-payload");
  });
  vi.stubGlobal("fetch", fetcher);
  expect(
    await sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
      finalidade: OPERACIONAL,
      retries: 0,
    }),
  ).toEqual({ sent: false, skipped: "send_error" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(
    fetcher.mock.calls.filter(([url]) => String(url).includes("/message/sendText/")),
  ).toHaveLength(1);
  expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive-provider-payload");
});
it("does not call a provider when configuration is absent", async () => {
  vi.stubEnv("EVOLUTION_API_KEY", "");
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect(
    await sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
      finalidade: OPERACIONAL,
      retries: 0,
    }),
  ).toEqual({ sent: false, skipped: "provider_not_configured" });
  expect(fetcher).not.toHaveBeenCalled();
});
it("probes the provider even when cached status says connected", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ state: "close" }), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);

  await expect(
    sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
      finalidade: OPERACIONAL,
      retries: 0,
    }),
  ).resolves.toEqual({ sent: false, skipped: "not_connected" });

  expect(fetcher).toHaveBeenCalledOnce();
  expect(fence.apply).toHaveBeenCalledWith(
    "shop-a",
    expect.objectContaining({ status: "connected" }),
    "disconnected",
  );
});
it("does not send when a disconnect supersedes the live provider probe", async () => {
  fence.apply.mockResolvedValueOnce({
    applied: false,
    reason: "generation_changed",
    status: "disconnected",
    instanceName: "qa-only",
    generation: 8,
  });
  const fetcher = vi.fn().mockResolvedValue(openResponse());
  vi.stubGlobal("fetch", fetcher);

  await expect(
    sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
      finalidade: OPERACIONAL,
      retries: 0,
    }),
  ).resolves.toEqual({ sent: false, skipped: "status_superseded:generation_changed" });

  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0]?.[0])).toContain("/instance/connectionState/");
});
it("does not send media when getShopInstance loses the status fence", async () => {
  fence.apply.mockResolvedValueOnce({
    applied: false,
    reason: "generation_changed",
    status: "disconnected",
    instanceName: "qa-only",
    generation: 8,
  });
  const fetcher = vi.fn().mockResolvedValue(openResponse());
  vi.stubGlobal("fetch", fetcher);

  await expect(
    sendMediaForShop("shop-a", "synthetic-destination", {
      mediatype: "image",
      media: "https://example.invalid/synthetic.png",
      finalidade: OPERACIONAL,
    }),
  ).resolves.toEqual({ sent: false, skipped: "not_connected" });

  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0]?.[0])).toContain("/instance/connectionState/");
});
// R50 lote 4a: o envio não tem chave de idempotência na Evolution. Só o que
// certamente não saiu é tentado de novo (com as novas tentativas padrão, 3
// POSTs no máximo); o incerto sai na primeira, sem repetir o POST.
function erroDeRede(codigo: string): Error {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error(codigo), { code: codigo }),
  });
}
async function enviarComPadrao(resposta: () => Response | Promise<Response>) {
  vi.useFakeTimers();
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/instance/connectionState/")) return openResponse();
    return resposta();
  });
  vi.stubGlobal("fetch", fetcher);
  const result = sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
    finalidade: OPERACIONAL,
  });
  await vi.runAllTimersAsync();
  const envio = await result;
  const posts = fetcher.mock.calls.filter(([url]) =>
    String(url).includes("/message/sendText/"),
  ).length;
  return { envio, posts };
}
it.each([
  ["erro genérico", () => Promise.reject(new Error("synthetic"))],
  [
    "prazo estourado",
    () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
  ],
  ["conexão caída no meio", () => Promise.reject(erroDeRede("ECONNRESET"))],
  ["socket caído depois de aberto", () => Promise.reject(erroDeRede("UND_ERR_SOCKET"))],
  ["5xx", () => new Response("falhou", { status: 503 })],
  ["408", () => new Response("demorou", { status: 408 })],
  // a Evolution 2.3.7 devolve 400 também para o erro que veio depois do envio
  ["400 que não prova a recusa", () => new Response("Error: Timed Out", { status: 400 })],
])("R50 lote 4a: envio incerto (%s) não repete o POST e volta send_error", async (_n, resposta) => {
  const { envio, posts } = await enviarComPadrao(resposta);
  expect(envio).toEqual({ sent: false, skipped: "send_error" });
  expect(posts).toBe(1);
});
it.each([
  ["conexão recusada", () => Promise.reject(erroDeRede("ECONNREFUSED"))],
  ["nome que não resolve", () => Promise.reject(erroDeRede("ENOTFOUND"))],
  ["DNS temporário", () => Promise.reject(erroDeRede("EAI_AGAIN"))],
  ["prazo de conexão do undici", () => Promise.reject(erroDeRede("UND_ERR_CONNECT_TIMEOUT"))],
  ["429", () => new Response("calma", { status: 429 })],
])(
  "R50 lote 4a: o que certamente não saiu (%s) é tentado de novo e volta envio_recusado",
  async (_n, resposta) => {
    const { envio, posts } = await enviarComPadrao(resposta);
    expect(envio).toEqual({ sent: false, skipped: "envio_recusado", recusa: "passageiro" });
    expect(posts).toBe(3);
  },
);
it("R50 lote 4a: 4xx do pedido não repete o POST e volta envio_recusado", async () => {
  const semWhatsApp = { response: { message: [{ exists: false, number: "x" }] } };
  const { envio, posts } = await enviarComPadrao(
    () => new Response(JSON.stringify(semWhatsApp), { status: 400 }),
  );
  expect(envio).toEqual({ sent: false, skipped: "envio_recusado", recusa: "numero" });
  expect(posts).toBe(1);
});
it("R50 lote 4a: recusada e depois aceita, a nova tentativa entrega", async () => {
  let vez = 0;
  const { envio, posts } = await enviarComPadrao(() =>
    vez++ === 0
      ? Promise.reject(erroDeRede("ECONNREFUSED"))
      : new Response(JSON.stringify({ key: { id: "qa-message" } }), { status: 200 }),
  );
  expect(envio).toEqual({ sent: true, externalId: "qa-message" });
  expect(posts).toBe(2);
});
it.each([{}, "not-a-receipt", { key: { id: " " } }, { id: 7 }])(
  "keeps a successful HTTP response without a valid receipt uncertain: %j",
  async (body) => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return url.includes("/instance/connectionState/")
        ? openResponse()
        : new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal("fetch", fetcher);
    expect(
      await sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
        finalidade: OPERACIONAL,
        retries: 0,
      }),
    ).toEqual({ sent: false, skipped: "send_error" });
    expect(
      fetcher.mock.calls.filter(([url]) => String(url).includes("/message/sendText/")),
    ).toHaveLength(1);
  },
);
it("acknowledges a provider response with a non-empty message identifier", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return url.includes("/instance/connectionState/")
        ? openResponse()
        : new Response(JSON.stringify({ key: { id: "qa-message" } }), { status: 200 });
    }),
  );
  expect(
    await sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
      finalidade: OPERACIONAL,
      retries: 0,
    }),
  ).toEqual({ sent: true, externalId: "qa-message" });
});

it("R50: a reconferência antes do POST recusa depois da instância conferida e nada é enviado", async () => {
  const ordem: string[] = [];
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    ordem.push(url.includes("/instance/connectionState/") ? "instancia" : "post");
    if (url.includes("/instance/connectionState/")) return openResponse();
    return new Response(JSON.stringify({ key: { id: "nao-devia" } }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetcher);
  const antesDoPost = vi.fn(async () => {
    ordem.push("reconferencia");
    return "envio_a_revisar";
  });
  expect(
    await sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
      finalidade: OPERACIONAL,
      antesDoPost,
    }),
  ).toEqual({ sent: false, skipped: "envio_a_revisar" });
  // teste de quebra: sem a reconferência, o POST saía depois da revisão
  expect(ordem).toEqual(["instancia", "reconferencia"]);
});

it("R50: a reconferência que deixa enviar segue para o POST", async () => {
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/instance/connectionState/")) return openResponse();
    return new Response(JSON.stringify({ key: { id: "msg-1" } }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetcher);
  expect(
    await sendTextForShop("shop-a", "synthetic-destination", "synthetic-message", {
      finalidade: OPERACIONAL,
      antesDoPost: async () => null,
    }),
  ).toEqual({ sent: true, externalId: "msg-1" });
});

it("R50 lote 4a: pedido comum com 4xx não é repetido (antes o catch repetia o próprio erro)", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => new Response("não existe", { status: 404 }));
  vi.stubGlobal("fetch", fetcher);
  const pedido = getConnectionState("qa-only").catch((e: unknown) => e);
  await vi.runAllTimersAsync();
  expect(await pedido).toBeInstanceOf(EvolutionApiError);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("R50 lote 4a: pedido comum com 5xx segue sendo repetido", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => new Response("caiu", { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  const pedido = getConnectionState("qa-only").catch((e: unknown) => e);
  await vi.runAllTimersAsync();
  expect(await pedido).toBeInstanceOf(EvolutionApiError);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
