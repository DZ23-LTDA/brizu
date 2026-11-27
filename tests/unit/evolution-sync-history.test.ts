/**
 * Sincronização retroativa do WhatsApp (Evolution):
 * - falha ao ler as conversas não vira "sucesso com zero mensagens";
 * - contato @lid com telefone no alternativo cria a conversa e importa as
 *   mensagens dele;
 * - mensagens além do limite: resultado parcial, com as contagens.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  erroConversas: null as null | { message: string },
  conversas: [] as Array<{ id: string; phone: string }>,
  contatos: [] as unknown[],
  mensagens: [] as unknown[],
  upsertsConversas: [] as Array<Record<string, unknown>>,
  upsertsMensagens: [] as Array<Record<string, unknown>>,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/evolution.server", () => ({
  findWebhook: async () => ({ enabled: true }),
  setWebhook: async () => undefined,
  buildWebhookUrl: () => "https://x",
  findContacts: async () => m.contatos,
  findMessages: async () => m.mensagens,
}));

const LOJA = "11111111-1111-4111-8111-111111111111";

vi.mock("@/integrations/supabase/client.server", () => {
  const tabela = (nome: string) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () =>
      nome === "shops"
        ? { data: { id: LOJA, whatsapp_instance_name: "inst-1" }, error: null }
        : { data: null, error: null };
    q.upsert = async (linhas: Array<Record<string, unknown>>) => {
      if (nome === "whatsapp_conversations") {
        m.upsertsConversas.push(...linhas);
        for (const l of linhas) {
          if (!m.conversas.some((c) => c.phone === l.phone)) {
            m.conversas.push({ id: `conv-${String(l.phone)}`, phone: String(l.phone) });
          }
        }
      }
      if (nome === "whatsapp_messages") m.upsertsMensagens.push(...linhas);
      return { error: null, count: linhas.length };
    };
    // await da consulta das conversas da loja
    q.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve(
        nome === "whatsapp_conversations"
          ? m.erroConversas
            ? { data: null, error: m.erroConversas }
            : { data: m.conversas, error: null }
          : { data: [], error: null },
      ).then(ok);
    return q;
  };
  return {
    supabaseAdmin: {
      rpc: async () => ({ data: true, error: null }),
      from: tabela,
    },
  };
});

import { evolutionSyncHistory } from "@/lib/evolution.functions";

type Resultado = {
  ok: boolean;
  messagesInserted: number;
  parcial?: boolean;
  importacao: {
    processadas: number;
    naoProcessadas: number;
    semTelefone: number;
    semConversa: number;
    semId: number;
  };
  error?: string;
};
const sincronizar = () =>
  (evolutionSyncHistory as unknown as (a: unknown) => Promise<Resultado>)({
    data: { shopId: LOJA },
    context: { userId: "u1" },
  });

const msg = (id: string, key: Record<string, unknown>, ts = 1_700_000_000) => ({
  key: { id, fromMe: false, ...key },
  messageTimestamp: ts,
  message: { conversation: "oi" },
});

describe("evolutionSyncHistory", () => {
  beforeEach(() => {
    m.erroConversas = null;
    m.conversas = [];
    m.contatos = [];
    m.mensagens = [];
    m.upsertsConversas = [];
    m.upsertsMensagens = [];
  });

  it("falha ao ler as conversas: resultado não é sucesso", async () => {
    m.mensagens = [msg("a", { remoteJid: "5511999990000@s.whatsapp.net" })];
    m.erroConversas = { message: "timeout" };
    const r = await sincronizar();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/conversations_read/);
    expect(m.upsertsMensagens).toHaveLength(0);
  });

  it("contato @lid com telefone no alternativo: conversa criada e mensagem importada", async () => {
    m.contatos = [
      { remoteJid: "123@lid", remoteJidAlt: "5511988887777@s.whatsapp.net", pushName: "Ana" },
    ];
    m.mensagens = [
      msg("b", { remoteJid: "123@lid", remoteJidAlt: "5511988887777@s.whatsapp.net" }),
    ];
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(m.upsertsConversas.map((c) => c.phone)).toEqual(["5511988887777"]);
    expect(m.upsertsMensagens).toHaveLength(1);
    expect(r.importacao).toMatchObject({ processadas: 1, semTelefone: 0, semConversa: 0 });
  });

  it("grupo não vira conversa e é contado como sem telefone", async () => {
    m.mensagens = [msg("c", { remoteJid: "123-456@g.us" })];
    const r = await sincronizar();
    expect(r.importacao.semTelefone).toBe(1);
    expect(m.upsertsMensagens).toHaveLength(0);
  });

  it("mensagem sem id: fica de fora, contada, e o resultado é parcial", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.mensagens = [
      {
        key: { remoteJid: "5511999990000@s.whatsapp.net" },
        messageTimestamp: 1,
        message: { conversation: "x" },
      },
    ];
    const r = await sincronizar();
    expect(r.importacao.semId).toBe(1);
    expect(r.parcial).toBe(true);
    expect(m.upsertsMensagens).toHaveLength(0);
  });

  it("sem id conta como sem id mesmo sem telefone ou sem conversa", async () => {
    m.mensagens = [
      { key: { remoteJid: "123-456@g.us" }, messageTimestamp: 1, message: { conversation: "x" } },
      {
        key: { remoteJid: "5511977770000@s.whatsapp.net" },
        messageTimestamp: 2,
        message: { conversation: "y" },
      },
      { messageTimestamp: 3, message: { conversation: "z" } },
    ];
    const r = await sincronizar();
    expect(r.importacao).toMatchObject({ semId: 3, semTelefone: 0, semConversa: 0 });
  });

  it("acima de 1000 mensagens: resultado parcial com as não processadas", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.mensagens = Array.from({ length: 1003 }, (_, i) =>
      msg(`m${i}`, { remoteJid: "5511999990000@s.whatsapp.net" }, 1_700_000_000 + i),
    );
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(r.parcial).toBe(true);
    expect(r.importacao).toMatchObject({ processadas: 1000, naoProcessadas: 3 });
  });
});
