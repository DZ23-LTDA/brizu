import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Gancho de cron do pedido de avaliação (src/routes/api/public/hooks/
 * review-requests.ts) rodando de verdade, com o mock único do Supabase e a
 * entrega da Evolution simulada. Decisões do orquestrador (2026-12-02):
 * - o número vai com o 55 e só número brasileiro válido é enviado (a
 *   Evolution recebe o número como vem);
 * - a consulta tira quem está sem telefone (nulo ou vazio) e pega os mais
 *   antigos primeiro: sem telefone não ocupa o lote e segue elegível;
 * - telefone presente e fora do padrão é marcado como TRATADO
 *   (review_request_sent_at) e registrado sem o número.
 */
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  send: vi.fn(),
  rate: vi.fn(),
  info: vi.fn(),
  portao: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendTextForShop: state.send }));
vi.mock("@/lib/atendimento/portao-do-envio.server", () => ({ consultarPortao: state.portao }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: state.rate,
  getClientIp: () => "synthetic-loopback",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), info: state.info, warn: vi.fn() },
}));
// a pausa entre dois envios da mesma loja não faz parte destes casos (tem teste próprio)
vi.mock("@/lib/atendimento/pedidos-de-avaliacao", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/atendimento/pedidos-de-avaliacao")>()),
  PAUSA_ENTRE_ENVIOS_DA_LOJA_MS: 0,
}));
import { Route as Reviews } from "@/routes/api/public/hooks/review-requests";

type Post = (context: { request: Request }) => Promise<Response>;
const review = (Reviews.options.server as { handlers: { POST: Post } }).handlers.POST;
const request = () => ({
  request: new Request("https://qa.example.invalid/job", {
    method: "POST",
    headers: { "x-cron-secret": "qa-synthetic-cron" },
  }),
});

/** atendimento concluído há `horas` horas (dentro da janela de 2 h a 14 dias) */
function atendimento(id: string, phone: string | null, horas = 3): Row {
  return {
    id,
    shop_id: "shop-a",
    client_id: `client-${id}`,
    status: "completed",
    starts_at: new Date(Date.now() - horas * 3600000).toISOString(),
    review_request_sent_at: null,
    confirmation_sent_at: null,
    reminder_24h_sent_at: null,
    reminder_2h_sent_at: null,
    shops: { name: "QA", slug: "qa", timezone: "America/Sao_Paulo" },
    clients: phone === null ? null : { name: "Sintético Teste", phone },
  };
}

function montar(linhas: Row[]) {
  state.sb = makeSupabaseMock(
    { appointments: linhas, idempotency_keys: [] },
    { gravar: true, unicas: { idempotency_keys: ["key"] } },
  );
}
const linha = (id: string) => state.sb!.tabelas.appointments!.find((r) => r.id === id)!;

async function rodarUma() {
  const resposta = await review(request());
  return { status: resposta.status, corpo: (await resposta.json()) as Record<string, number> };
}

async function rodar(phone: string | null) {
  montar([atendimento("appointment-a", phone)]);
  return rodarUma();
}

beforeEach(() => {
  // meio-dia em São Paulo: dentro do horário de envio (9h às 20h), com o relógio parado
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T15:00:00Z"));
  vi.stubEnv("CRON_SECRET", "qa-synthetic-cron");
  state.send.mockReset().mockResolvedValue({ sent: true });
  state.rate.mockReset().mockResolvedValue({ allowed: true });
  state.portao.mockReset().mockResolvedValue("liberado");
  state.info.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("pedido de avaliação: número entregue com o 55", () => {
  it.each([
    ["11987654321", "5511987654321"],
    ["(11) 98765-4321", "5511987654321"],
    [" 21 3333-4444 ", "552133334444"],
    ["+55 11 98765-4321", "5511987654321"],
    ["5511987654321", "5511987654321"],
    ["55991234567", "5555991234567"], // DDD 55 (RS) sem DDI
  ])("%j é entregue como %j", async (cadastro, entregue) => {
    const { status, corpo } = await rodar(cadastro);
    expect(status).toBe(200);
    expect(corpo.sent).toBe(1);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send).toHaveBeenCalledWith("shop-a", entregue, expect.any(String), {
      finalidade: { tipo: "avaliacao", clienteId: expect.any(String) },
      retries: 0,
    });
  });
});

describe("sem telefone: a consulta tira e o atendimento segue elegível", () => {
  it.each([null, ""])("%j não entra no lote nem é marcado", async (cadastro) => {
    const { status, corpo } = await rodar(cadastro);
    expect(status).toBe(200);
    expect(corpo.considered).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
    expect(linha("appointment-a").review_request_sent_at).toBeNull();
  });

  it("ganhando telefone dentro da janela, é enviado", async () => {
    montar([atendimento("appointment-a", "")]);
    expect((await rodarUma()).corpo.sent).toBe(0);
    linha("appointment-a").clients = { name: "Sintético Teste", phone: "11987654321" };
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(1);
    expect(state.send).toHaveBeenCalledWith("shop-a", "5511987654321", expect.any(String), {
      finalidade: { tipo: "avaliacao", clienteId: expect.any(String) },
      retries: 0,
    });
  });
});

describe("telefone fora do padrão brasileiro: tratado e registrado sem o número", () => {
  it.each([
    "   ",
    "abc",
    "123",
    "9876-5432",
    "98765-4321",
    "351912345678", // Portugal, 12 dígitos sem o 55
    "+351 912 345 678",
    "+1 415 555 2671 0",
    "12345678901234",
    "011987654321", // zero de tronco
    "55011987654321",
    "5511987654321999",
  ])("%j: não envia, marca tratado e registra sem o número", async (cadastro) => {
    const { status, corpo } = await rodar(cadastro);
    expect(status).toBe(200);
    expect(corpo.skipped).toBe(1);
    expect(corpo.sent).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
    expect(linha("appointment-a").review_request_sent_at).not.toBeNull();
    expect(state.info).toHaveBeenCalledTimes(1);
    const registro = JSON.stringify(state.info.mock.calls[0]);
    expect(registro).toContain("appointment-a");
    expect(registro).toContain("invalid_phone");
    if (cadastro.trim()) expect(registro).not.toContain(cadastro.trim());
    expect(registro).not.toContain("Sintético");

    // marcado como tratado: a próxima execução não o pega de novo
    state.info.mockReset();
    const segunda = await rodarUma();
    expect(segunda.corpo.considered).toBe(0);
    expect(state.info).not.toHaveBeenCalled();
  });
});

describe("falha ao marcar o inválido como tratado", () => {
  it("conta como pulado E pede recuperação (503), sem enviar", async () => {
    const erros = { "appointments.update": { code: "XX000", message: "falha sintética" } };
    state.sb = makeSupabaseMock(
      { appointments: [atendimento("appointment-a", "351912345678")], idempotency_keys: [] },
      { gravar: true, unicas: { idempotency_keys: ["key"] }, erros },
    );
    const { status, corpo } = await rodarUma();
    expect(status).toBe(503);
    expect(corpo.skipped).toBe(1);
    expect(corpo.recoveryRequired).toBe(1);
    expect(state.send).not.toHaveBeenCalled();
    expect(linha("appointment-a").review_request_sent_at).toBeNull();
  });
});

describe("pulados não seguram o atendimento válido", () => {
  it("60 sem telefone mais antigos + 1 válido: o válido sai na primeira execução", async () => {
    const semTelefone = Array.from({ length: 60 }, (_, i) =>
      atendimento(`sem-${i}`, i % 2 ? null : "", 100 + i),
    );
    montar([...semTelefone, atendimento("valido", "11987654321", 3)]);
    const { status, corpo } = await rodarUma();
    expect(status).toBe(200);
    expect(corpo.sent).toBe(1);
    expect(linha("valido").review_request_sent_at).not.toBeNull();
    // os sem telefone seguem elegíveis (nada marcado)
    expect(semTelefone.every((a) => linha(a.id as string).review_request_sent_at === null)).toBe(
      true,
    );
  });

  it("60 com telefone inválido mais antigos + 1 válido: nenhum volta e o válido sai", async () => {
    const invalidos = Array.from({ length: 60 }, (_, i) =>
      atendimento(`inv-${i}`, "351912345678", 100 + i),
    );
    montar([...invalidos, atendimento("valido", "11987654321", 3)]);
    // teto de 20 por loja em cada execução, dos mais antigos: as três primeiras tratam 20
    // inválidos cada uma (os tratados não voltam)
    for (let i = 0; i < 3; i++) {
      const rodada = await rodarUma();
      expect(rodada.corpo.considered).toBe(20);
      expect(rodada.corpo.skipped).toBe(20);
    }
    // a 4ª pega só o válido
    const segunda = await rodarUma();
    expect(segunda.corpo.considered).toBe(1);
    expect(segunda.corpo.sent).toBe(1);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(invalidos.every((a) => linha(a.id as string).review_request_sent_at !== null)).toBe(
      true,
    );
  });

  it("os mais antigos vêm primeiro", async () => {
    montar([atendimento("novo", "11987654321", 3), atendimento("antigo", "21987654321", 300)]);
    await rodarUma();
    const enviados = state.send.mock.calls.map((c) => c[1]);
    expect(enviados).toEqual(["5521987654321", "5511987654321"]);
  });
});
