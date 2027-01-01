import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Botões de IA do atendimento ("Sugerir resposta" e a análise do contato): um script com a conta de alguém da equipe não
 * gasta sem fim. O contador aqui soma como rate_limit_check, um pedido por vez; a soma de dois pedidos ao mesmo tempo no
 * banco é do ON CONFLICT daquela função.
 */
const estado = vi.hoisted(() => ({
  baldes: new Map<string, number>(),
  contadorFora: false,
  aiChat: vi.fn(),
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler: (h: unknown) => h,
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
// Aqui, e não em client.server: vinte import() ao mesmo tempo de um módulo simulado recebem o verdadeiro
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => new Proxy({}, { get: (_, nome) => Reflect.get(estado.sb!, nome) }),
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({ aiChat: estado.aiChat }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string, limite: number) => {
    if (estado.contadorFora) return { allowed: false, count: 0, retryAfter: 60 };
    const count = (estado.baldes.get(chave) ?? 0) + 1;
    estado.baldes.set(chave, count);
    return { allowed: count <= limite, count, retryAfter: 240 };
  },
}));

import { analyzeContactAI } from "@/lib/atendimento/contact-ai.functions";
import { suggestConversationReply } from "@/lib/atendimento/conversation-copilot.functions";
import { LIMITES_DOS_BOTOES_DE_IA } from "@/lib/sofia/teto-da-ia";
import { recusaDaAnalise, recusaDaSugestao } from "@/lib/sofia/teto-da-ia.server";

type Resposta = { ok: boolean; aviso?: string; skipped?: string };
type Fn = (a: { data: unknown; context: unknown }) => Promise<Resposta>;
const chamar = (fn: unknown, data: unknown, userId: string) =>
  (fn as Fn)({ data, context: { supabase: estado.sb, userId } });
const sugerir = (userId = "ana") =>
  chamar(suggestConversationReply, { conversationId: "conv-1", shopId: "loja-1" }, userId);
const analisar = () =>
  chamar(analyzeContactAI, { conversation_id: "conv-1", shop_id: "loja-1", force: true }, "ana");

const DIA = "2026-12-27";
const daPessoa = (id: string) => `atendimento:sugestao:pessoa:${id}`;
const doDia = `atendimento:sugestao:dia:loja-1:${DIA}`;
const daAnalise = `atendimento:analise:dia:loja-1:${DIA}`;

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "chave-de-teste");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${DIA}T15:00:00Z`) });
  estado.baldes.clear();
  estado.contadorFora = false;
  estado.aiChat.mockReset().mockResolvedValue({ ok: true, text: "Olá!" });
  estado.sb = makeSupabaseMock(
    {
      whatsapp_conversations: [
        {
          id: "conv-1",
          shop_id: "loja-1",
          phone: "5511900000001",
          contact_name: "Rui",
          client_id: null,
          ai_memory_summary: null,
          ai_last_analyzed_at: null,
        },
      ],
      shops: [{ id: "loja-1", name: "Estúdio", timezone: "America/Sao_Paulo" }],
      whatsapp_messages: [
        {
          conversation_id: "conv-1",
          shop_id: "loja-1",
          direction: "inbound",
          body: "oi",
          media_type: null,
          created_at: "2026-12-27T10:00:00Z",
        },
      ],
    },
    { gravar: true, rpc: { is_shop_staff: () => ({ data: true, error: null }) } },
  );
  return () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  };
});

describe("sugerir resposta", () => {
  it("os limites são 30 em 10 minutos por pessoa e 500 por dia no estabelecimento", () => {
    expect(LIMITES_DOS_BOTOES_DE_IA).toEqual({
      sugestao: { porPessoa: 30, janelaDaPessoaEmMinutos: 10, porEstabelecimentoNoDia: 500 },
      analise: { porEstabelecimentoNoDia: 200 },
    });
  });

  it("a 31ª da mesma pessoa não chama a IA, diz quando volta e não consome o dia; outra pessoa segue", async () => {
    for (let i = 0; i < 30; i++) expect((await sugerir()).ok).toBe(true);
    expect(await sugerir()).toMatchObject({
      ok: false,
      aviso: expect.stringMatching(/Volta em 4 minutos; até lá, escreva a resposta/),
    });
    expect(estado.aiChat).toHaveBeenCalledTimes(30);
    expect(estado.baldes.get(doDia)).toBe(30);
    expect((await sugerir("bia")).ok).toBe(true);
  });

  it("a 501ª do estabelecimento no dia não chama a IA, de quem quer que seja", async () => {
    estado.baldes.set(doDia, 499);
    expect((await sugerir("ana")).ok).toBe(true);
    expect(await sugerir("bia")).toMatchObject({
      ok: false,
      aviso: expect.stringMatching(/Voltam amanhã/),
    });
    expect(estado.aiChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["da pessoa", daPessoa("ana"), 29],
    ["do dia", doDia, 499],
  ])("duas ao mesmo tempo na última vaga %s: uma só chama a IA", async (_n, chave, usadas) => {
    estado.baldes.set(chave, usadas);
    const respostas = await Promise.all([sugerir(), sugerir()]);
    expect(respostas.filter((r) => r.ok)).toHaveLength(1);
    expect(estado.aiChat).toHaveBeenCalledTimes(1);
  });
});

describe("análise do contato", () => {
  it("a 201ª do dia não chama a IA e diz quando volta", async () => {
    estado.baldes.set(daAnalise, 200);
    expect(await analisar()).toMatchObject({
      ok: false,
      skipped: "limite",
      aviso: expect.stringMatching(/Voltam amanhã/),
    });
    expect(estado.aiChat).not.toHaveBeenCalled();
  });

  it("a recusa pelo limite não marca a conversa como analisada", async () => {
    estado.baldes.set(daAnalise, 200);
    await analisar();
    const conversa = estado.sb!.tabelas.whatsapp_conversations![0] as {
      ai_last_analyzed_at: unknown;
    };
    expect(conversa.ai_last_analyzed_at).toBeNull();
  });

  it("pedidos juntos na mesma conversa gastam um só do dia: um script não esvazia o dia dos outros", async () => {
    await Promise.all(Array.from({ length: 20 }, analisar));
    expect(estado.baldes.get(daAnalise)).toBe(1);
    expect(estado.aiChat).toHaveBeenCalledTimes(1);
  });

  it("a 200ª ainda passa", async () => {
    estado.baldes.set(daAnalise, 199);
    await analisar();
    expect(estado.aiChat).toHaveBeenCalledTimes(1);
  });
});

it("quem não é da equipe não gasta o limite do estabelecimento", async () => {
  estado.sb = makeSupabaseMock(estado.sb!.tabelas, {
    rpc: { is_shop_staff: () => ({ data: false, error: null }) },
  });
  await expect(sugerir("de-fora")).rejects.toThrow();
  await expect(analisar()).rejects.toThrow();
  expect(estado.baldes.size).toBe(0);
});

it("contador fora do ar recusa os dois, e o aviso não culpa quem pediu", async () => {
  estado.contadorFora = true;
  for (const r of [await sugerir(), await analisar()])
    expect(r).toMatchObject({ ok: false, aviso: expect.stringMatching(/conferir o limite/) });
  expect(estado.aiChat).not.toHaveBeenCalled();
});

it("o dia é o do estabelecimento: vira à meia-noite dele", async () => {
  estado.baldes.set(doDia, 500);
  estado.baldes.set(daAnalise, 200);
  const antes = new Date("2026-12-28T02:59:00Z");
  const depois = new Date("2026-12-28T03:00:00Z");
  const fuso = "America/Sao_Paulo";
  expect(await recusaDaSugestao("loja-1", "ana", fuso, antes)).toMatch(/amanhã/);
  expect(await recusaDaSugestao("loja-1", "ana", fuso, depois)).toBeNull();
  expect(await recusaDaAnalise("loja-1", fuso, antes)).toMatch(/amanhã/);
  expect(await recusaDaAnalise("loja-1", fuso, depois)).toBeNull();
});
