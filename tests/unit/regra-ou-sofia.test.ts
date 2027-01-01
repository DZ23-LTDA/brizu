/**
 * Uma mensagem, uma resposta (20261124003645): a regra do estabelecimento e a Sofia nunca respondem as duas.
 *   Evolution: a decisão é do banco, na gravação (tests/sql/resposta-automatica.sql); aqui, que o webhook é o único a pedir a Sofia.
 *   API oficial: a Sofia não é acionada em caso nenhum, com ou sem regra que case.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  sofia: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/sofia/sofia-trace.server", () => ({
  createSofiaTracer: () => ({ emit: vi.fn() }),
}));
vi.mock("@/lib/sofia/sofia-barber.server", () => ({ sofiaBarberReply: estado.sofia }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", () => ({
  fichaPeloWhatsApp: async () => ({ ficha: null }),
}));

import { processWhatsAppInbound } from "@/lib/atendimento/whatsapp-inbound.server";

describe("API oficial: só a regra pode responder", () => {
  let rpcs: string[];
  let tabelas: string[];
  let regraCasa: boolean;
  let prova: string | null;

  beforeEach(() => {
    rpcs = [];
    tabelas = [];
    estado.sofia.mockReset();
    const sb = makeSupabaseMock(
      {
        shops: [{ id: "loja-1", phone: "5511900000000", whatsapp_status: "connected" }],
        whatsapp_conversations: [],
        whatsapp_messages: [],
      },
      {
        gravar: true,
        padroes: { whatsapp_conversations: { id: "conversa-1" } },
        rpc: {
          brizu_resposta_automatica: () => regraCasa,
          brizu_receber_prova_do_numero: () => prova,
        },
      },
    );
    const { from, rpc } = sb;
    sb.from = ((t: string) => {
      tabelas.push(t);
      return from.call(sb, t);
    }) as typeof from;
    sb.rpc = ((nome: string, args: never) => {
      rpcs.push(nome);
      return rpc.call(sb, nome, args);
    }) as typeof rpc;
    estado.sb = sb;
  });

  it.each([
    ["casa", true],
    ["não casa", false],
  ])("a regra %s: uma pergunta ao banco, e a Sofia não é acionada", async (_caso, casa) => {
    regraCasa = casa;
    await processWhatsAppInbound({
      from: "5561999990000",
      to: "5511900000000",
      external_id: "wamid-1",
      body: "qual o endereço?",
    });
    expect(estado.sb!.tabelas.whatsapp_messages).toHaveLength(1);
    expect(rpcs).toEqual(["brizu_resposta_automatica"]);
    expect(new Set(tabelas)).toEqual(
      new Set(["shops", "whatsapp_conversations", "whatsapp_messages"]),
    );
    expect(estado.sofia).not.toHaveBeenCalled();
  });

  // receberProvaDoNumero é a de verdade: só o banco é dublê
  it.each([
    ["confirma o número: a página responde, e a regra não é perguntada", "confirmada", []],
    ["não é de nenhum pedido: é mensagem comum", null, ["brizu_resposta_automatica"]],
  ])("o código da página %s", async (_caso, resultado, depois) => {
    regraCasa = true;
    prova = resultado;
    await processWhatsAppInbound({
      from: "5561999990000",
      to: "5511900000000",
      external_id: "wamid-2",
      body: "Oi! Meu código é BZ-ABCD2345",
    });
    expect(rpcs).toEqual(["brizu_receber_prova_do_numero", ...depois]);
  });
});

describe("a fila da Sofia tem uma entrada só", () => {
  const fontes = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("types.ts"))
    .map((f) => [f.replaceAll("\\", "/"), readFileSync(join("src", f), "utf8")] as const);
  const quemUsa = (trecho: RegExp) => fontes.filter(([, t]) => trecho.test(t)).map(([f]) => f);

  it("só o webhook da Evolution grava a mensagem pela porta que chama a Sofia", () => {
    expect(quemUsa(/persist_whatsapp_message_with_sofia_outbox/)).toEqual([
      "routes/api/public/evolution-webhook/$instanceId.ts",
    ]);
  });

  it("ninguém grava na fila direto, e só a API oficial pergunta pela regra depois de gravar", () => {
    expect(quemUsa(/from\(\s*["'`]sofia_dispatch_outbox/)).toEqual([]);
    expect(quemUsa(/["'`]brizu_resposta_automatica["'`]/)).toEqual([
      "lib/atendimento/whatsapp-inbound.server.ts",
    ]);
  });
});
