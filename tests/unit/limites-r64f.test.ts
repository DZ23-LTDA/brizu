import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * R64, item 5: tetos e o que não vai ao navegador.
 *   V20: a lista de integrações não devolve credencial cifrada, segredo nem config;
 *   V21: o teste de voz não escreve na conversa de um cliente e tem teto por loja;
 *   V24: a consulta de horários para remarcar tem teto por conta.
 */
const m = vi.hoisted(() => ({
  admin: null as unknown,
  chaves: [] as string[],
  negar: null as RegExp | null,
  sofia: vi.fn(),
  ficha: vi.fn(),
  calculo: vi.fn(),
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
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.admin;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string) => {
    m.chaves.push(chave);
    return { allowed: !m.negar?.test(chave), count: 1, retryAfter: 0 };
  },
}));
vi.mock("@/lib/sofia/sofia-barber.server", () => ({ sofiaBarberReply: m.sofia }));
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", () => ({ fichaPeloWhatsApp: m.ficha }));
vi.mock("@/lib/availability.server", () => ({
  computeShopAvailability: m.calculo,
  opcoesDaRemarcacao: () => ({}),
}));

const { listProviders } = await import("@/lib/plataforma/integration-hub.functions");
const { sendSofiaWhatsAppVoiceTest } = await import("@/lib/sofia/sofia-barber.functions");
const { getRescheduleAvailability } = await import("@/lib/availability.functions");

const LOJA = "11111111-1111-4111-8111-111111111111";
const AG = "22222222-2222-4222-8222-222222222222";
type Linha = Record<string, unknown>;
let sessao: ReturnType<typeof makeSupabaseMock>;
let admin: ReturnType<typeof makeSupabaseMock>;
const chamar = (fn: unknown, data: Linha) =>
  (fn as (a: unknown) => Promise<unknown>)({
    data,
    context: { userId: "dona", supabase: sessao },
  });

beforeEach(() => {
  m.chaves = [];
  m.negar = null;
  m.sofia.mockReset().mockResolvedValue({ ok: true });
  m.ficha.mockReset().mockResolvedValue({ ficha: null, ambiguo: false, erro: null });
  m.calculo.mockReset().mockResolvedValue({ slots: [], notes: [] });
  sessao = makeSupabaseMock(
    {
      integration_providers: [
        {
          id: "ip-1",
          shop_id: LOJA,
          kind: "whatsapp",
          provider: "cloud_api",
          enabled: true,
          last_status: "ok",
          last_checked_at: null,
          last_error: null,
          config: { verify_token: "segredo-antigo" },
          secret_refs: { access_token: "segredo-em-texto" },
          credentials_enc: { accessToken: "enc1:cifrado" },
        },
      ],
      appointments: [{ id: AG, shop_id: LOJA, professional_id: "p-1", service_id: "s-1" }],
    },
    { gravar: true, rpc: { brizu_dona_da_loja: () => true } },
  );
  admin = makeSupabaseMock(
    { whatsapp_conversations: [], whatsapp_messages: [], services: [] },
    { gravar: true, unicas: { whatsapp_conversations: [["shop_id", "phone"]] } },
  );
  m.admin = admin;
});

describe("V20: lista de integrações", () => {
  it("pede só as colunas dos cartões: nada de credencial, segredo ou config", async () => {
    expect(await chamar(listProviders, { shop_id: LOJA })).toEqual([
      {
        kind: "whatsapp",
        provider: "cloud_api",
        enabled: true,
        last_status: "ok",
        last_checked_at: null,
        last_error: null,
      },
    ]);
  });
});

describe("V21: teste de voz da Sofia", () => {
  const testar = (phone = "11 99999-0000") =>
    chamar(sendSofiaWhatsAppVoiceTest, { shop_id: LOJA, phone });
  const conversas = () => admin.tabelas.whatsapp_conversations!;
  const nadaMudou = () => {
    expect(admin.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(m.sofia).not.toHaveBeenCalled();
  };

  it.each(["11999990000", "5511999990000"])(
    "número com conversa de cliente (gravada como %s): recusa, sem trocar o nome nem escrever nela",
    async (phone) => {
      conversas().push({ id: "c-1", shop_id: LOJA, phone, contact_name: "Maria", tags: [] });
      await expect(testar()).rejects.toThrow(/já é de um cliente/);
      expect(conversas()[0]!.contact_name).toBe("Maria");
      nadaMudou();
    },
  );

  it("número com ficha de cliente, sem conversa: recusa", async () => {
    m.ficha.mockResolvedValue({ ficha: { id: "f-1", name: "Maria" }, ambiguo: false, erro: null });
    await expect(testar()).rejects.toThrow(/já é de um cliente/);
    nadaMudou();
  });

  it("o cliente escreve DURANTE a conferência: recusa e não sobrescreve a conversa dele", async () => {
    m.ficha.mockImplementation(async () => {
      conversas().push({
        id: "c-1",
        shop_id: LOJA,
        phone: "11999990000",
        contact_name: "Maria",
        tags: [],
      });
      return { ficha: null, ambiguo: false, erro: null };
    });
    await expect(testar()).rejects.toThrow(/já é de um cliente/);
    expect(conversas()).toHaveLength(1);
    expect(conversas()[0]).toMatchObject({ contact_name: "Maria", tags: [] });
    expect(m.sofia).not.toHaveBeenCalled();
  });

  it("a conversa do teste recebeu mensagem de verdade: deixa de servir para teste", async () => {
    await testar();
    admin.tabelas.whatsapp_messages!.push({
      id: "msg-real",
      conversation_id: conversas()[0]!.id,
      shop_id: LOJA,
      direction: "inbound",
      external_id: "wamid-1",
    });
    await expect(testar()).rejects.toThrow(/já é de um cliente/);
    expect(m.sofia).toHaveBeenCalledTimes(1);
  });

  it("mensagem de verdade chega depois da conferência: a fala do teste sai e a Sofia não responde", async () => {
    await testar();
    const mensagens = admin.tabelas.whatsapp_messages!;
    const antes = mensagens.length;
    const inserir = mensagens.push.bind(mensagens);
    // a do cliente entra junto com a do teste, já depois da primeira conferência
    vi.spyOn(mensagens, "push").mockImplementationOnce((...linhas) =>
      inserir(...linhas, {
        id: "msg-real",
        conversation_id: conversas()[0]!.id,
        shop_id: LOJA,
        direction: "inbound",
        external_id: "wamid-1",
      }),
    );
    await expect(testar()).rejects.toThrow(/escreveu para esse número durante o teste/);
    expect(admin.tabelas.whatsapp_messages!.slice(antes).map((l) => l.id)).toEqual(["msg-real"]);
    expect(m.sofia).toHaveBeenCalledTimes(1);
  });

  it("não deu para conferir o número: não testa", async () => {
    m.ficha.mockResolvedValue({ ficha: null, ambiguo: false, erro: "fora" });
    await expect(testar()).rejects.toThrow(/Não foi possível conferir/);
    nadaMudou();
  });

  it("número livre: testa, e testa de novo na conversa do próprio teste", async () => {
    await testar();
    expect(m.sofia).toHaveBeenCalledTimes(1);
    expect(conversas()[0]).toMatchObject({ contact_name: "Teste Sofia", tags: ["teste_da_sofia"] });
    // a Sofia recebe a fala do teste como alvo: mensagem que chegar depois não é respondida por ele
    expect(m.sofia).toHaveBeenLastCalledWith(
      LOJA,
      conversas()[0]!.id,
      admin.tabelas.whatsapp_messages![0]!.id,
      expect.any(Function),
      undefined,
      undefined,
      expect.any(Function),
    );
    // a Sofia pode ter criado a ficha no primeiro teste: a conversa marcada continua valendo
    m.ficha.mockResolvedValue({ ficha: { id: "f-1", name: "Teste" }, ambiguo: false, erro: null });
    await testar();
    expect(m.sofia).toHaveBeenCalledTimes(2);
  });

  it("passou do teto da loja: recusa sem escrever", async () => {
    m.negar = /^sofia:teste-de-voz:loja:/;
    await expect(testar()).rejects.toThrow(/Limite de testes/);
    nadaMudou();
  });
});

describe("V24: horários para remarcar", () => {
  it("barrado não lê o atendimento nem calcula a agenda", async () => {
    const pedir = () =>
      chamar(getRescheduleAvailability, { appointmentId: AG, dateISO: "2026-12-28" });
    await pedir();
    expect(m.calculo).toHaveBeenCalledTimes(1);
    expect(m.chaves).toEqual(["horarios:remarcar:conta:dona"]);
    const leituras = sessao.chamadas.length;
    m.negar = /^horarios:remarcar:conta:/;
    await expect(pedir()).rejects.toThrow(/Aguarde um instante/);
    expect(m.calculo).toHaveBeenCalledTimes(1);
    expect(sessao.chamadas).toHaveLength(leituras);
  });
});
