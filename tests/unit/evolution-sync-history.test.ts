/**
 * Sincronização retroativa do WhatsApp (Evolution):
 * - falha ao ler as conversas não vira "sucesso com zero mensagens";
 * - contato @lid com telefone no alternativo cria a conversa e importa as
 *   mensagens dele;
 * - histórico paginado (R10): lê página a página até o fim; acima do teto de
 *   páginas, devolve de onde continuar e a próxima chamada segue dali.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** falhas de banco por "tabela.operação", lidas na hora de cada chamada */
  erros: {} as Record<string, { message: string; code?: string }>,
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
  /** regravação do webhook sob o lease (conferirWebhookEvolution do hub) */
  conferir: vi.fn(),
  setWebhook: vi.fn(),
}));

vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));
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
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  MENSAGENS_POR_PAGINA: 500,
  findWebhook: async () => ({ enabled: true, url: "https://x" }),
  setWebhook: m.setWebhook,
  buildWebhookUrl: () => "https://x",
  findContacts: async () => m.contatos,
  findMessages: async (_inst: string, pagina = 1) => {
    m.paginasPedidas.push(pagina);
    if (m.falharBuscaNaPagina === pagina) throw new Error("evolution timeout");
    m.paginaAtual = pagina;
    if (m.falharGravacaoNaPagina !== null && pagina >= m.falharGravacaoNaPagina)
      m.erros["whatsapp_messages.upsert"] = { message: "timeout" };
    else delete m.erros["whatsapp_messages.upsert"];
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
const OUTRA_LOJA = "22222222-2222-4222-8222-222222222222";
/** dono principal da LOJA (o único com acesso à sincronização) */
const DONO = "u1";

vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  conferirWebhookEvolution: m.conferir,
  categoriaFalhaWebhook: () => "falha_desconhecida",
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

type Linha = Record<string, unknown>;
/**
 * Mock único do Supabase em modo estrito (correção 11): shops,
 * whatsapp_conversations e whatsapp_messages são tabelas de verdade, com as
 * chaves únicas do banco (shop_id+phone e shop_id+external_id). A OUTRA loja
 * tem uma conversa com o MESMO telefone: nada da sincronização pode cair nela.
 * O acesso é o RPC real (is_shop_primary_owner) respondido pela regra da loja.
 */
function montar(
  conversas: Array<{ id: string; phone: string }> = [],
  mensagensIniciais: Linha[] = [],
) {
  m.sb = makeSupabaseMock(
    {
      shops: [
        { id: LOJA, whatsapp_instance_name: "dz23_111111111111411181111111" },
        { id: OUTRA_LOJA, whatsapp_instance_name: "dz23_222222222222422282222222" },
      ],
      whatsapp_conversations: [
        ...conversas.map((c) => ({ ...c, shop_id: LOJA, contact_name: null })),
        { id: "conv-da-outra", shop_id: OUTRA_LOJA, phone: "5511999990000", contact_name: "X" },
      ],
      whatsapp_messages: mensagensIniciais,
    },
    {
      gravar: true,
      erros: m.erros,
      unicas: {
        whatsapp_conversations: ["shop_id", "phone"],
        whatsapp_messages: ["shop_id", "external_id"],
      },
      rpc: {
        is_shop_primary_owner: (a) => {
          const args = a as { _shop_id?: string; _user_id?: string };
          return args._shop_id === LOJA && args._user_id === DONO;
        },
        // segredo de teste (>= 16 caracteres)
        get_or_create_evolution_webhook_secret: () => "segredo-de-teste-0123456789",
      },
    },
  );
}
const conversasDaLoja = () =>
  m.sb!.tabelas.whatsapp_conversations!.filter((c) => c.shop_id === LOJA);
const mensagens = () => m.sb!.tabelas.whatsapp_messages! as Linha[];
/** linhas mandadas ao upsert de mensagens (inclusive as que o banco ignorou) */
const enviadas = () =>
  m
    .sb!.chamadas.filter((c) => c.tabela === "whatsapp_messages" && c.operacao === "upsert")
    .flatMap((c) => c.dados as Linha[]);

import { evolutionSyncHistory } from "@/lib/atendimento/evolution.functions";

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
const sincronizar = (desdePagina?: number, userId = DONO) =>
  (evolutionSyncHistory as unknown as (a: unknown) => Promise<Resultado>)({
    data: desdePagina ? { shopId: LOJA, desdePagina } : { shopId: LOJA },
    context: { userId },
  });

const msg = (id: string, key: Record<string, unknown>, ts = 1_700_000_000) => ({
  key: { id, fromMe: false, ...key },
  messageTimestamp: ts,
  message: { conversation: "oi" },
});

describe("evolutionSyncHistory", () => {
  beforeEach(() => {
    for (const k of Object.keys(m.erros)) delete m.erros[k];
    montar();
    m.contatos = [];
    m.mensagens = [];
    m.paginas = null;
    m.paginasPedidas = [];
    m.falharGravacaoNaPagina = null;
    m.paginaAtual = 1;
    m.falharBuscaNaPagina = null;
    m.paginaInformada = null;
    m.respostaCrua = undefined;
    m.conferir.mockReset();
    m.conferir.mockResolvedValue({ ok: true, situacao: "regravado" });
    m.setWebhook.mockReset();
  });

  it("webhook: regravado só sob o lease (conferirWebhookEvolution), nunca direto", async () => {
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(m.conferir).toHaveBeenCalledWith(LOJA, { timeoutMs: 5_000 });
    expect(m.setWebhook).not.toHaveBeenCalled();
  });

  it("webhook com delete/logout em curso: nada escrito, a sincronização avisa e segue", async () => {
    m.conferir.mockResolvedValueOnce({ ok: false, categoria: "operacao_em_andamento" });
    const r = (await sincronizar()) as Resultado & { syncErrors?: string[] };
    expect(m.setWebhook).not.toHaveBeenCalled();
    expect(JSON.stringify(r)).toMatch(/webhook/);
  });

  it("mensagem já gravada não é sobrescrita pela sincronização (ex.: status lida não volta a entregue)", async () => {
    const jaGravada = {
      id: "msg-1",
      shop_id: LOJA,
      conversation_id: "conv-1",
      external_id: "ja",
      direction: "inbound",
      body: "texto original",
      status: "read",
    };
    montar([{ id: "conv-1", phone: "5511999990000" }], [jaGravada]);
    m.mensagens = [
      msg("ja", { remoteJid: "5511999990000@s.whatsapp.net" }),
      msg("nova", { remoteJid: "5511999990000@s.whatsapp.net" }),
    ];
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(mensagens()).toEqual([
      jaGravada,
      expect.objectContaining({ external_id: "nova", status: "delivered" }),
    ]);
    // só a nova conta como inserida
    expect(r.messagesInserted).toBe(1);
  });

  it("mensagens do telefone que a OUTRA loja também tem vão para a conversa DESTA loja", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
    m.mensagens = [msg("iso", { remoteJid: "5511999990000@s.whatsapp.net" })];
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(mensagens()).toEqual([
      expect.objectContaining({ shop_id: LOJA, conversation_id: "conv-1", external_id: "iso" }),
    ]);
    const daOutra = m.sb!.tabelas.whatsapp_conversations!.find((c) => c.shop_id === OUTRA_LOJA);
    expect(daOutra).toEqual({
      id: "conv-da-outra",
      shop_id: OUTRA_LOJA,
      phone: "5511999990000",
      contact_name: "X",
    });
  });

  it("conversa criada para telefone que só a OUTRA loja tinha: a releitura é desta loja", async () => {
    m.mensagens = [msg("nova", { remoteJid: "5511999990000@s.whatsapp.net" })];
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    const nova = conversasDaLoja();
    expect(nova).toHaveLength(1);
    expect(mensagens()).toEqual([
      expect.objectContaining({ shop_id: LOJA, conversation_id: nova[0]!.id }),
    ]);
    // a ordem das linhas no banco não é garantida: sem o filtro de loja, a
    // releitura traria também a conversa da outra loja e poderia gravar nela
    const releitura = m.sb!.chamadas.find(
      (c) =>
        c.tabela === "whatsapp_conversations" &&
        c.operacao === "select" &&
        c.filtros.some(([f]) => f === "in"),
    )!;
    expect(releitura.filtros).toEqual([
      ["eq", "shop_id", LOJA],
      ["in", "phone", ["5511999990000"]],
    ]);
  });

  it("contato importado não altera a conversa de mesmo telefone da OUTRA loja", async () => {
    m.contatos = [{ remoteJid: "5511999990000@s.whatsapp.net", pushName: "Novo nome" }];
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(conversasDaLoja()).toEqual([
      expect.objectContaining({ shop_id: LOJA, phone: "5511999990000", contact_name: "Novo nome" }),
    ]);
    expect(
      m.sb!.tabelas.whatsapp_conversations!.find((c) => c.shop_id === OUTRA_LOJA)!.contact_name,
    ).toBe("X");
  });

  it("quem não é o dono principal da loja: sem acesso, não fala com o provedor nem grava", async () => {
    m.mensagens = [msg("x", { remoteJid: "5511999990000@s.whatsapp.net" })];
    const r = await sincronizar(undefined, "outro-usuario");
    expect(r).toMatchObject({ ok: false, error: "Sem acesso a este estabelecimento." });
    expect(m.paginasPedidas).toEqual([]);
    expect(m.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(m.sb!.chamadasRpc).toEqual([
      { nome: "is_shop_primary_owner", args: { _shop_id: LOJA, _user_id: "outro-usuario" } },
    ]);
  });

  it("falha ao ler as conversas: resultado não é sucesso", async () => {
    m.mensagens = [msg("a", { remoteJid: "5511999990000@s.whatsapp.net" })];
    m.erros["whatsapp_conversations.select"] = { message: "timeout" };
    const r = await sincronizar();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/conversations_read/);
    expect(enviadas()).toHaveLength(0);
    expect(mensagens()).toHaveLength(0);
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
    expect(conversasDaLoja().map((c) => c.phone)).toEqual(["5511988887777"]);
    expect(mensagens()).toEqual([
      expect.objectContaining({
        shop_id: LOJA,
        external_id: "b",
        conversation_id: conversasDaLoja()[0]!.id,
      }),
    ]);
    expect(r.importacao).toMatchObject({ processadas: 1, semTelefone: 0, semConversa: 0 });
  });

  it("grupo não vira conversa e é contado como sem telefone", async () => {
    m.mensagens = [msg("c", { remoteJid: "123-456@g.us" })];
    const r = await sincronizar();
    expect(r.importacao.semTelefone).toBe(1);
    expect(mensagens()).toHaveLength(0);
  });

  it("mensagem sem id: fica de fora, contada, e o resultado é parcial", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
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
    expect(mensagens()).toHaveLength(0);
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
    montar([{ id: "conv-1", phone: "5511999990000" }]);
    m.mensagens = Array.from({ length: 1003 }, (_, i) =>
      msg(`m${i}`, { remoteJid: "5511999990000@s.whatsapp.net" }, 1_700_000_000 + i),
    );
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(r.parcial).toBe(false);
    expect(r.proximaPagina).toBeNull();
    expect(r.importacao.processadas).toBe(1003);
    expect(mensagens()).toHaveLength(1003);
  }, 30_000); // 1003 mensagens pela sincronização inteira (o tamanho é o que o caso prova, acima do teto de 1000): 1,2 a 2,3 s sozinho no brizu-unit e mais de 5 s com a máquina ocupada

  it("histórico paginado: lê todas as páginas até o fim", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
    m.paginas = [0, 1, 2].map((p) =>
      Array.from({ length: 3 }, (_, i) =>
        msg(`p${p}-${i}`, { remoteJid: "5511999990000@s.whatsapp.net" }),
      ),
    );
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2, 3]);
    expect(r.proximaPagina).toBeNull();
    expect(r.parcial).toBe(false);
    expect(mensagens()).toHaveLength(9);
  });

  it("falha ao gravar uma página: para nela e a continuação recomeça da MESMA página", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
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
    // a página 2 foi regravada na retomada sem duplicar (chave única do banco)
    expect(mensagens().map((x) => x.external_id)).toEqual(["f0", "f1", "f2", "f3"]);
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
    montar([{ id: "conv-1", phone: "5511999990000" }]);
    m.paginas = [
      [msg("c0", { remoteJid: "5511999990000@s.whatsapp.net" })],
      [msg("c1", { remoteJid: "5511999990000@s.whatsapp.net" })],
    ];
    m.paginaInformada = 5;
    const r = await sincronizar();
    expect(mensagens()).toHaveLength(1);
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
    montar([{ id: "conv-1", phone: "5511999990000" }]);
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
    // a 2ª página (repetida) também foi mandada ao banco; a chave única guarda uma só
    expect(enviadas()).toHaveLength(2);
    expect(mensagens()).toHaveLength(1);
    expect(r.parcial).toBe(true);
    expect(r.proximaPagina).toBeNull();
  });

  it("página vazia no meio, com total conhecido: segue até a última", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
    m.paginas = [
      [msg("v1", { remoteJid: "5511999990000@s.whatsapp.net" })],
      [],
      [msg("v3", { remoteJid: "5511999990000@s.whatsapp.net" })],
    ];
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2, 3]);
    expect(r.proximaPagina).toBeNull();
    expect(mensagens()).toHaveLength(2);
  });

  it("mensagem de contato sem conversa: a conversa é criada e a mensagem importada", async () => {
    montar();
    m.mensagens = [msg("n1", { remoteJid: "5511988887777@s.whatsapp.net" })];
    const r = await sincronizar();
    expect(r.ok).toBe(true);
    expect(mensagens()).toHaveLength(1);
    expect(conversasDaLoja().map((c) => c.phone)).toEqual(["5511988887777"]);
    expect(r.importacao).toMatchObject({ processadas: 1, semConversa: 0 });
  });

  it("ciclo de páginas não consecutivo (1, 2, 1): detectado como paginação não confiável", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
    const p1 = [msg("y1", { remoteJid: "5511999990000@s.whatsapp.net" })];
    const p2 = [msg("y2", { remoteJid: "5511999990000@s.whatsapp.net" })];
    m.paginas = [p1, p2, p1, p2];
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2, 3]);
    expect(r.parcial).toBe(true);
    expect(r.proximaPagina).toBeNull();
  });

  it("API que ignora a página (devolve a mesma): para e marca o resultado como parcial", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
    const mesma = [msg("r0", { remoteJid: "5511999990000@s.whatsapp.net" })];
    m.paginas = [mesma, mesma, mesma];
    const r = await sincronizar();
    expect(m.paginasPedidas).toEqual([1, 2]);
    expect(r.parcial).toBe(true);
    expect(r.proximaPagina).toBeNull();
  });

  it("acima do teto de páginas: devolve de onde continuar, e continuar lê o resto", async () => {
    montar([{ id: "conv-1", phone: "5511999990000" }]);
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
    expect(new Set(mensagens().map((x) => x.external_id)).size).toBe(12);
  });
});
