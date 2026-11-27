/**
 * Sincronização retroativa do WhatsApp (Evolution):
 * - falha ao ler as conversas não vira "sucesso com zero mensagens";
 * - contato @lid com telefone no alternativo cria a conversa e importa as
 *   mensagens dele;
 * - histórico paginado (R10): lê página a página até o fim; acima do teto de
 *   páginas, devolve de onde continuar e a próxima chamada segue dali.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  erroConversas: null as null | { message: string },
  conversas: [] as Array<{ id: string; phone: string }>,
  contatos: [] as unknown[],
  mensagens: [] as unknown[],
  /** páginas no formato da Evolution v2 (null = API sem paginação) */
  paginas: null as null | unknown[][],
  paginasPedidas: [] as number[],
  /** falha ao gravar mensagens a partir desta página (null = nunca) */
  falharGravacaoNaPagina: null as null | number,
  paginaAtual: 1,
  falharBuscaNaPagina: null as null | number,
  /** página que a API diz ter devolvido (null = a pedida) */
  paginaInformada: null as null | number,
  /** resposta crua da página (substitui o envelope), para simular resposta inválida */
  respostaCrua: undefined as unknown,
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
  MENSAGENS_POR_PAGINA: 500,
  findWebhook: async () => ({ enabled: true, url: "https://x" }),
  setWebhook: async () => undefined,
  buildWebhookUrl: () => "https://x",
  findContacts: async () => m.contatos,
  findMessages: async (_inst: string, pagina = 1) => {
    m.paginasPedidas.push(pagina);
    if (m.falharBuscaNaPagina === pagina) throw new Error("evolution timeout");
    m.paginaAtual = pagina;
    if (m.respostaCrua !== undefined) return m.respostaCrua;
    if (!m.paginas) return m.mensagens;
    return {
      messages: {
        total: 0,
        pages: m.paginas.length,
        currentPage: m.paginaInformada ?? pagina,
        records: m.paginas[pagina - 1] ?? [],
      },
    };
  },
}));

const LOJA = "11111111-1111-4111-8111-111111111111";

vi.mock("@/integrations/supabase/client.server", () => {
  const tabela = (nome: string) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.in = () => q;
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
      if (nome === "whatsapp_messages") {
        if (m.falharGravacaoNaPagina !== null && m.paginaAtual >= m.falharGravacaoNaPagina)
          return { error: { message: "timeout" }, count: null };
        m.upsertsMensagens.push(...linhas);
      }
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
      // get_or_create_evolution_webhook_secret: segredo de teste (>= 16 caracteres)
      rpc: async (nome: string) =>
        nome === "get_or_create_evolution_webhook_secret"
          ? { data: "segredo-de-teste-0123456789", error: null }
          : { data: true, error: null },
      from: tabela,
    },
  };
});

import { evolutionSyncHistory } from "@/lib/evolution.functions";

type Resultado = {
  ok: boolean;
  messagesInserted: number;
  parcial?: boolean;
  proximaPagina?: number | null;
  importacao: {
    processadas: number;
    semTelefone: number;
    semConversa: number;
    semId: number;
  };
  error?: string;
};
const sincronizar = (desdePagina?: number) =>
  (evolutionSyncHistory as unknown as (a: unknown) => Promise<Resultado>)({
    data: desdePagina ? { shopId: LOJA, desdePagina } : { shopId: LOJA },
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
    m.paginas = null;
    m.paginasPedidas = [];
    m.falharGravacaoNaPagina = null;
    m.paginaAtual = 1;
    m.falharBuscaNaPagina = null;
    m.paginaInformada = null;
    m.respostaCrua = undefined;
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

  it("API sem paginação (lista): importa todas, sem teto de 1000", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.mensagens = Array.from({ length: 1003 }, (_, i) =>
      msg(`m${i}`, { remoteJid: "5511999990000@s.whatsapp.net" }, 1_700_000_000 + i),
    );
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(r.parcial).toBe(false);
    expect(r.proximaPagina).toBeNull();
    expect(r.importacao.processadas).toBe(1003);
    expect(m.upsertsMensagens).toHaveLength(1003);
  });

  it("histórico paginado: lê todas as páginas até o fim", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.paginas = [0, 1, 2].map((p) =>
      Array.from({ length: 3 }, (_, i) =>
        msg(`p${p}-${i}`, { remoteJid: "5511999990000@s.whatsapp.net" }),
      ),
    );
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2, 3]);
    expect(r.proximaPagina).toBeNull();
    expect(r.parcial).toBe(false);
    expect(m.upsertsMensagens).toHaveLength(9);
  });

  it("falha ao gravar uma página: para nela e a continuação recomeça da MESMA página", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.paginas = Array.from({ length: 4 }, (_, p) => [
      msg(`f${p}`, { remoteJid: "5511999990000@s.whatsapp.net" }),
    ]);
    m.falharGravacaoNaPagina = 2;
    const r = await sincronizar();
    expect(r.ok).toBe(false);
    expect(r.proximaPagina).toBe(2);
    expect(m.paginasPedidas).toEqual([1, 2]);
    m.falharGravacaoNaPagina = null;
    m.paginasPedidas = [];
    const retomada = await sincronizar(2);
    expect(m.paginasPedidas).toEqual([2, 3, 4]);
    expect(retomada.proximaPagina).toBeNull();
    expect([...new Set(m.upsertsMensagens.map((x) => x.external_id))]).toEqual([
      "f0",
      "f1",
      "f2",
      "f3",
    ]);
  });

  it("erro do provedor já na 1ª página: devolve a própria página 1 para retomar", async () => {
    m.paginas = [[msg("e0", { remoteJid: "5511999990000@s.whatsapp.net" })]];
    m.falharBuscaNaPagina = 1;
    const r = await sincronizar();
    expect(r.ok).toBe(false);
    expect(r.proximaPagina).toBe(1);
  });

  it("página repetida cujos registros não têm id também é detectada", async () => {
    const semId = [
      { key: { remoteJid: "123-456@g.us" }, messageTimestamp: 5, message: { conversation: "x" } },
    ];
    m.paginas = [semId, semId, semId];
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2]);
    expect(r.parcial).toBe(true);
  });

  it("API informa outra página já na 1ª: grava as mensagens e para (paginação não confiável)", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.paginas = [
      [msg("c0", { remoteJid: "5511999990000@s.whatsapp.net" })],
      [msg("c1", { remoteJid: "5511999990000@s.whatsapp.net" })],
    ];
    m.paginaInformada = 5;
    const r = await sincronizar();
    expect(m.upsertsMensagens).toHaveLength(1);
    expect(r.parcial).toBe(true);
    expect(r.proximaPagina).toBeNull();
  });

  it.each([[null], [{}], ["<html>erro</html>"]])(
    "resposta inválida do provedor (%j): erro com retomada na mesma página, nunca 'fim'",
    async (resposta) => {
      m.respostaCrua = resposta;
      const r = await sincronizar(3);
      expect(r.ok).toBe(false);
      expect(r.proximaPagina).toBe(3);
    },
  );

  it("página divergente que repete uma anterior ainda é gravada antes de parar", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    const p1 = [msg("d1", { remoteJid: "5511999990000@s.whatsapp.net" })];
    m.paginas = [p1, p1, p1];
    // a 2ª resposta diz ser a página 7 e repete a 1ª
    const original = m.paginaInformada;
    let chamadas = 0;
    Object.defineProperty(m, "paginaInformada", {
      configurable: true,
      get: () => (chamadas++ === 0 ? null : 7),
      set: () => undefined,
    });
    const r = await sincronizar();
    Object.defineProperty(m, "paginaInformada", {
      configurable: true,
      writable: true,
      value: original,
    });
    expect(m.paginasPedidas).toEqual([1, 2]);
    expect(m.upsertsMensagens).toHaveLength(2);
    expect(r.parcial).toBe(true);
    expect(r.proximaPagina).toBeNull();
  });

  it("página vazia no meio, com total conhecido: segue até a última", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.paginas = [
      [msg("v1", { remoteJid: "5511999990000@s.whatsapp.net" })],
      [],
      [msg("v3", { remoteJid: "5511999990000@s.whatsapp.net" })],
    ];
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2, 3]);
    expect(r.proximaPagina).toBeNull();
    expect(m.upsertsMensagens).toHaveLength(2);
  });

  it("mensagem de contato sem conversa: a conversa é criada e a mensagem importada", async () => {
    m.conversas = [];
    m.mensagens = [msg("n1", { remoteJid: "5511988887777@s.whatsapp.net" })];
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(m.upsertsMensagens).toHaveLength(1);
    expect(r.importacao).toMatchObject({ processadas: 1, semConversa: 0 });
  });

  it("ciclo de páginas não consecutivo (1, 2, 1): detectado como paginação não confiável", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    const p1 = [msg("y1", { remoteJid: "5511999990000@s.whatsapp.net" })];
    const p2 = [msg("y2", { remoteJid: "5511999990000@s.whatsapp.net" })];
    m.paginas = [p1, p2, p1, p2];
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2, 3]);
    expect(r.parcial).toBe(true);
    expect(r.proximaPagina).toBeNull();
  });

  it("API que ignora a página (devolve a mesma): para e marca o resultado como parcial", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    const mesma = [msg("r0", { remoteJid: "5511999990000@s.whatsapp.net" })];
    m.paginas = [mesma, mesma, mesma];
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2]);
    expect(r.parcial).toBe(true);
    expect(r.proximaPagina).toBeNull();
  });

  it("acima do teto de páginas: devolve de onde continuar, e continuar lê o resto", async () => {
    m.conversas = [{ id: "conv-1", phone: "5511999990000" }];
    m.paginas = Array.from({ length: 12 }, (_, p) => [
      msg(`q${p}`, { remoteJid: "5511999990000@s.whatsapp.net" }),
    ]);
    const primeira = await sincronizar();
    expect(primeira.ok).toBe(true);
    expect(primeira.parcial).toBe(true);
    expect(primeira.proximaPagina).toBe(11);
    expect(m.paginasPedidas).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    m.paginasPedidas = [];
    const segunda = await sincronizar(11);
    expect(m.paginasPedidas).toEqual([11, 12]);
    expect(segunda.proximaPagina).toBeNull();
    expect(new Set(m.upsertsMensagens.map((x) => x.external_id)).size).toBe(12);
  });
});
