/**
 * Central do WhatsApp (whatsapp-hub.functions.ts) por COMPORTAMENTO
 * (correção 11): chama as server functions com o Supabase simulado (mock único)
 * e confere o que volta ao navegador e o que é gravado. Substitui as asserções
 * de texto de tests/unit/whatsapp-human-operations.test.ts sobre este arquivo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  vivo: vi.fn(),
  provar: vi.fn(),
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    let middlewares: unknown[] = [];
    const b = {
      middleware: (m: unknown[]) => {
        middlewares = m;
        return b;
      },
      validator: (v: unknown) => {
        validar =
          typeof v === "function"
            ? (v as (d: unknown) => unknown)
            : (d) => (v as { parse: (d: unknown) => unknown }).parse(d);
        return b;
      },
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) =>
        Object.assign(
          async (a: { data: unknown; context: unknown }) =>
            h({ data: validar(a.data), context: a.context }),
          { middlewares },
        ),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: { quem: "so-a-pessoa" },
  requireSupabaseAuthOuSuporte: { quem: "tambem-o-suporte" },
}));
vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: { quem: "com-confirmacao" } }));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  getEvolutionStatus: (...a: unknown[]) => estado.vivo(...a),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));
vi.mock("@/lib/infra/secrets.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/secrets.server")>()),
  // envelope sintético "enc:<segredo>"
  encryptSecret: async (v: string) => `enc:${v}`,
  decryptSecret: async (v: string | null | undefined) =>
    v?.startsWith("enc:") ? v.slice(4) : null,
}));
// plano em dia: a recusa está em plano-nas-portas-do-servidor.test.ts
vi.mock("@/lib/loja/plano-em-dia.server", () => ({ exigirPlanoEmDia: async () => {} }));
// B2: a prova de posse na Graph API é simulada (o módulo dela tem teste próprio)
vi.mock("@/lib/atendimento/posse-do-numero-meta.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/posse-do-numero-meta.server")>()),
  provarPosseDoNumeroMeta: (...a: unknown[]) => estado.provar(...a),
}));

import {
  getWhatsAppStatus,
  switchWhatsAppProvider,
  updateMetaCredentials,
} from "@/lib/atendimento/whatsapp-hub.functions";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const USUARIO = "user-1";

type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const chamar = (fn: unknown, data: unknown, supabase: unknown) =>
  (fn as Fn)({ data, context: { supabase, userId: USUARIO } });

function banco(opcoes: { provedor?: string; gestao?: boolean; dono?: boolean } = {}) {
  return makeSupabaseMock(
    {
      shops: [
        {
          id: LOJA,
          whatsapp_status: "connected",
          active_whatsapp_provider: opcoes.provedor ?? "evolution",
          whatsapp_instance_name: "dz23_3a674076695b4c1c83509692",
        },
      ],
      integration_providers: [
        {
          id: "ip-1",
          updated_at: "2026-12-01T00:00:00Z",
          shop_id: LOJA,
          provider: "cloud_api",
          kind: "whatsapp",
          enabled: true,
          // linha antiga: verify_token no config e segredos em secret_refs
          config: { phone_number_id: "pn-1", waba_id: "waba-1", verify_token: "legado" },
          secret_refs: { access_token: "segredo-meta" },
        },
      ],
    },
    {
      rpc: {
        is_shop_manager: () => opcoes.gestao ?? true,
        is_shop_primary_owner: () => opcoes.dono ?? true,
      },
    },
  );
}

const ERRO_DO_INDICE_DO_NUMERO = {
  code: "23505",
  message:
    'duplicate key value violates unique constraint "integration_providers_whatsapp_phone_number_id_unico"',
};

beforeEach(() => {
  estado.vivo.mockReset();
  estado.provar
    .mockReset()
    .mockResolvedValue({ ok: true, wabaId: "waba-1", displayPhoneNumber: null });
  estado.admin = null;
});

describe("status do WhatsApp", () => {
  beforeEach(() => {
    estado.admin = banco();
  });

  it("não pede config pela sessão (a API não a entrega): vem do servidor, só das linhas que a sessão vê", async () => {
    const sessao = banco();
    sessao.tabelas.integration_providers![0]!.config = { phone_number_id: "da-sessao" };
    const r = await chamar(getWhatsAppStatus, { shopId: LOJA }, sessao);
    expect(r.providers).toMatchObject([{ config: { phone_number_id: "pn-1" } }]);
    // a gerente não vê a linha (política da dona principal): o servidor não a revela
    sessao.tabelas.integration_providers!.length = 0;
    expect((await chamar(getWhatsAppStatus, { shopId: LOJA }, sessao)).providers).toEqual([]);
  });

  it("nunca devolve segredos nem o verify_token legado ao navegador", async () => {
    estado.vivo.mockResolvedValue({ state: "CONNECTED" });
    const r = await chamar(getWhatsAppStatus, { shopId: LOJA }, banco());
    expect(r.providers).toEqual([
      {
        provider: "cloud_api",
        kind: "whatsapp",
        enabled: true,
        config: { phone_number_id: "pn-1", waba_id: "waba-1" },
        // linha de antes do B2: número sem posse provada (a tela mostra "a confirmar")
        posseProvadaEm: null,
      },
    ]);
    expect(JSON.stringify(r)).not.toContain("legado");
    expect(JSON.stringify(r)).not.toContain("segredo-meta");
  });

  it("Evolution: o status vem do provedor vivo, não do cache da loja", async () => {
    for (const [vivo, esperado] of [
      ["CONNECTED", "connected"],
      ["QR_PENDING", "connecting"],
      ["DISCONNECTED", "disconnected"],
    ] as const) {
      estado.vivo.mockResolvedValue({ state: vivo });
      const r = await chamar(getWhatsAppStatus, { shopId: LOJA }, banco());
      expect(r.status, vivo).toBe(esperado);
    }
    expect(estado.vivo).toHaveBeenCalledWith(LOJA);
  });

  it("Evolution fora do ar: mostra desconectado (nunca o verde antigo)", async () => {
    estado.vivo.mockRejectedValue(new Error("fora"));
    const r = await chamar(getWhatsAppStatus, { shopId: LOJA }, banco());
    expect(r.status).toBe("disconnected");
  });

  it("Meta: usa o status gravado (sem sonda da Evolution)", async () => {
    const r = await chamar(getWhatsAppStatus, { shopId: LOJA }, banco({ provedor: "meta" }));
    expect(r.status).toBe("connected");
    expect(estado.vivo).not.toHaveBeenCalled();
  });

  it("quem não é da gestão (recepção) não lê o status", async () => {
    await expect(
      chamar(getWhatsAppStatus, { shopId: LOJA }, banco({ gestao: false })),
    ).rejects.toThrow("forbidden");
  });
});

describe("troca de provedor", () => {
  it("só o dono troca; a troca é a RPC (troca + auditoria juntas), sem gravar shops", async () => {
    const sb = banco({ provedor: "meta" });
    await expect(
      chamar(switchWhatsAppProvider, { shopId: LOJA, provider: "evolution" }, sb),
    ).resolves.toEqual({ ok: true }); // nada além disso volta ao navegador
    expect(sb.chamadasRpc.at(-1)).toEqual({
      nome: "switch_whatsapp_provider",
      args: { _shop_id: LOJA, _provider: "evolution" },
    });
    expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });

  it.each([
    ["Meta phone ownership not verified", "A Meta ainda não confirmou"],
    ["Meta credentials are incomplete", "Salve as credenciais da Meta antes"],
  ])("a recusa do banco (%s) chega à tela em português, com o que fazer", async (banco_, tela) => {
    const sb = makeSupabaseMock(
      { shops: [{ id: LOJA, active_whatsapp_provider: "evolution" }] },
      {
        rpc: {
          is_shop_primary_owner: () => true,
          switch_whatsapp_provider: () => ({
            data: null,
            error: { code: "55000", message: banco_ },
          }),
        },
      },
    );
    await expect(
      chamar(switchWhatsAppProvider, { shopId: LOJA, provider: "meta" }, sb),
    ).rejects.toThrow(tela);
  });

  it("equipe que não é dona é recusada antes de qualquer troca", async () => {
    const sb = banco({ provedor: "meta", dono: false });
    await expect(
      chamar(switchWhatsAppProvider, { shopId: LOJA, provider: "evolution" }, sb),
    ).rejects.toThrow("only the shop owner can switch WhatsApp providers");
    expect(sb.chamadasRpc.map((c) => c.nome)).not.toContain("switch_whatsapp_provider");
    // nem gravação direta: a loja segue como estava
    expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(sb.tabelas.shops![0]).toMatchObject({ active_whatsapp_provider: "meta" });
  });
});

describe("credenciais da Meta", () => {
  it("reaproveita o verify_token legado do config quando não vem um novo", async () => {
    estado.admin = makeSupabaseMock(banco().tabelas, { gravar: true });
    const r = await chamar(
      updateMetaCredentials,
      { shopId: LOJA, phoneNumberId: "pn-novo" },
      banco(),
    );
    const linha = (estado.admin.tabelas.integration_providers ?? [])[0] as Record<
      string,
      Record<string, unknown>
    >;
    // segredos da Meta só cifrados; o texto puro legado sai de secret_refs (fica o verify_token)
    expect(linha.secret_refs).toEqual({ verify_token: "legado" });
    expect(linha.credentials_enc).toEqual({ accessToken: "enc:segredo-meta" });
    expect(linha.config).toEqual({ phone_number_id: "pn-novo", waba_id: "waba-1" });
    // B2: provou com o token legado de secret_refs e gravou a posse junto
    expect(estado.provar).toHaveBeenCalledWith({
      phoneNumberId: "pn-novo",
      wabaId: "waba-1",
      accessToken: "segredo-meta",
    });
    expect(linha).toMatchObject({
      phone_ownership_waba_id: "waba-1",
      phone_ownership_verified_by: USUARIO,
    });
    expect(linha.phone_ownership_verified_at).toEqual(expect.any(String));
    // o que volta ao navegador não carrega nenhum segredo
    expect(r).toEqual({ ok: true });
  });

  it("B2: sem a Meta confirmar a posse, recusa com o texto para a dona e não grava", async () => {
    const { TEXTO_SEM_POSSE } = await import("@/lib/atendimento/posse-do-numero-meta.server");
    const tabelas = banco().tabelas;
    // regra (a): a linha já tem posse provada; o salvar recusado não a derruba
    Object.assign(tabelas.integration_providers![0] as Record<string, unknown>, {
      phone_ownership_verified_at: "2026-12-01T00:00:00Z",
      phone_ownership_waba_id: "waba-1",
    });
    estado.admin = makeSupabaseMock(tabelas, { gravar: true });
    estado.provar.mockResolvedValue({ ok: false, motivo: "nao_pertence" });
    await expect(
      chamar(updateMetaCredentials, { shopId: LOJA, phoneNumberId: "pn-de-outra" }, banco()),
    ).rejects.toThrow(TEXTO_SEM_POSSE.nao_pertence);
    expect(estado.admin.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(estado.admin.tabelas.integration_providers![0]).toMatchObject({
      config: expect.objectContaining({ phone_number_id: "pn-1" }),
      phone_ownership_verified_at: "2026-12-01T00:00:00Z",
      phone_ownership_waba_id: "waba-1",
    });
  });

  it("B2: ids sem espaço e o App Secret cifrado", async () => {
    estado.admin = makeSupabaseMock(banco().tabelas, { gravar: true });
    await chamar(
      updateMetaCredentials,
      {
        shopId: LOJA,
        phoneNumberId: "  pn-novo  ",
        wabaId: " waba-1 ",
        appSecret: "segredo-do-app",
      },
      banco(),
    );
    expect(estado.provar).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumberId: "pn-novo", wabaId: "waba-1" }),
    );
    const linha = estado.admin.tabelas.integration_providers![0] as Record<string, unknown>;
    expect(linha.config).toEqual({ phone_number_id: "pn-novo", waba_id: "waba-1" });
    expect(linha.credentials_enc).toEqual({
      accessToken: "enc:segredo-meta",
      appSecret: "enc:segredo-do-app",
    });
    expect(JSON.stringify(linha.secret_refs)).not.toContain("segredo");
  });

  it("B2: o número de exibição da Meta fica no config (o webhook o usa)", async () => {
    estado.admin = makeSupabaseMock(banco().tabelas, { gravar: true });
    estado.provar.mockResolvedValueOnce({
      ok: true,
      wabaId: "waba-1",
      displayPhoneNumber: "+55 61 9999-0000",
    });
    await chamar(updateMetaCredentials, { shopId: LOJA, phoneNumberId: "pn-001" }, banco());
    const linha = estado.admin.tabelas.integration_providers![0] as Record<string, unknown>;
    expect(linha.config).toEqual({
      phone_number_id: "pn-001",
      waba_id: "waba-1",
      display_phone_number: "+55 61 9999-0000",
    });
  });

  it("B2: token salvo cifrado serve para provar sem digitar de novo", async () => {
    const tabelas = banco().tabelas;
    (tabelas.integration_providers![0] as Record<string, unknown>).secret_refs = {
      verify_token: "vt",
    };
    (tabelas.integration_providers![0] as Record<string, unknown>).credentials_enc = {
      accessToken: "enc:token-cifrado",
    };
    estado.admin = makeSupabaseMock(tabelas, { gravar: true });
    await chamar(updateMetaCredentials, { shopId: LOJA, phoneNumberId: "pn-001" }, banco());
    expect(estado.provar).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "token-cifrado" }),
    );
  });

  it("B2: as outras chaves de secret_refs ficam; saem só os segredos da Meta", async () => {
    const tabelas = banco().tabelas;
    (tabelas.integration_providers![0] as Record<string, unknown>).secret_refs = {
      verify_token: "vt",
      access_token: "token-legado",
      app_secret: "segredo-do-app-legado",
      outra_chave: "fica",
    };
    estado.admin = makeSupabaseMock(tabelas, { gravar: true });
    await chamar(updateMetaCredentials, { shopId: LOJA, phoneNumberId: "pn-001" }, banco());
    const linha = estado.admin.tabelas.integration_providers![0] as Record<string, unknown>;
    expect(linha.secret_refs).toEqual({ verify_token: "vt", outra_chave: "fica" });
    expect(linha.credentials_enc).toEqual({
      accessToken: "enc:token-legado",
      appSecret: "enc:segredo-do-app-legado",
    });
  });

  it("B2: token novo digitado é o que prova (não o salvo)", async () => {
    estado.admin = makeSupabaseMock(banco().tabelas, { gravar: true });
    await chamar(
      updateMetaCredentials,
      { shopId: LOJA, phoneNumberId: "pn-novo", accessToken: "token-novo-digitado" },
      banco(),
    );
    expect(estado.provar).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "token-novo-digitado" }),
    );
  });

  it.each([
    ["linha da própria loja criada por outra aba (duplo clique)", LOJA, "tente de novo"],
    ["número de fato em outra loja", "loja-de-outra-dona", "ligado a outra empresa"],
  ])("23505 do índice do número no primeiro salvar, %s", async (_caso, dona, mensagem) => {
    const tabelas = banco().tabelas;
    tabelas.integration_providers = [];
    estado.admin = makeSupabaseMock(tabelas, {
      gravar: true,
      erros: { "integration_providers.insert": ERRO_DO_INDICE_DO_NUMERO },
    });
    estado.provar.mockImplementationOnce(async () => {
      // enquanto a Meta respondia, outra gravação pôs o número numa linha
      estado.admin!.tabelas.integration_providers!.push({
        id: "ip-da-outra-gravacao",
        shop_id: dona,
        provider: "cloud_api",
        kind: "whatsapp",
        config: { phone_number_id: "pn-novo" },
      });
      return { ok: true, wabaId: "waba-1", displayPhoneNumber: null };
    });
    const erro = await chamar(
      updateMetaCredentials,
      { shopId: LOJA, phoneNumberId: "pn-novo", accessToken: "token-novo", verifyToken: "vt-novo" },
      banco(),
    ).catch((e: Error) => e);
    expect((erro as Error).message).toContain(mensagem);
    // nada da outra loja vai para a tela
    expect((erro as Error).message).not.toContain("loja-de-outra-dona");
  });

  it("B2: removida por outra aba enquanto a Meta respondia, o salvar não a reativa", async () => {
    estado.admin = makeSupabaseMock(banco().tabelas, { gravar: true });
    const linha = estado.admin.tabelas.integration_providers![0] as Record<string, unknown>;
    estado.provar.mockImplementationOnce(async () => {
      // removeMeta no meio (o gatilho renova updated_at)
      Object.assign(linha, {
        enabled: false,
        config: { state: "NOT_CONFIGURED" },
        updated_at: "2026-12-01T00:00:05Z",
      });
      return { ok: true, wabaId: "waba-1", displayPhoneNumber: null };
    });
    await expect(
      chamar(updateMetaCredentials, { shopId: LOJA, phoneNumberId: "pn-001" }, banco()),
    ).rejects.toThrow("Nada foi gravado");
    expect(linha).toMatchObject({ enabled: false, config: { state: "NOT_CONFIGURED" } });
    expect(linha.phone_ownership_verified_at).toBeUndefined();
  });

  it("B2: App Secret salvo que não decifra para o salvar, em vez de apagá-lo calado", async () => {
    const tabelas = banco().tabelas;
    (tabelas.integration_providers![0] as Record<string, unknown>).credentials_enc = {
      appSecret: "envelope-que-nao-decifra",
    };
    estado.admin = makeSupabaseMock(tabelas, { gravar: true });
    await expect(
      chamar(updateMetaCredentials, { shopId: LOJA, phoneNumberId: "pn-001" }, banco()),
    ).rejects.toThrow("Não foi possível ler as credenciais da Meta já salvas");
    expect(estado.admin.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });

  it("B2: falha ao ler a conexão salva não vira primeira configuração", async () => {
    estado.admin = makeSupabaseMock(banco().tabelas, {
      gravar: true,
      erros: { "integration_providers.select": { message: "rede caiu" } },
    });
    await expect(
      chamar(updateMetaCredentials, { shopId: LOJA, phoneNumberId: "pn-001" }, banco()),
    ).rejects.toThrow("Não foi possível ler a conexão da Meta agora");
    expect(estado.provar).not.toHaveBeenCalled();
    expect(estado.admin.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });

  it("quem não é dono não grava credenciais", async () => {
    estado.admin = makeSupabaseMock({}, { gravar: true });
    await expect(
      chamar(
        updateMetaCredentials,
        { shopId: LOJA, phoneNumberId: "pn-novo" },
        banco({ dono: false }),
      ),
    ).rejects.toThrow("forbidden");
    expect(estado.admin.chamadas).toEqual([]);
  });
});

describe("autenticação exigida", () => {
  it("toda server function registra o middleware de sessão (o userId não vem do navegador)", async () => {
    const { requireSupabaseAuthOuSuporte } =
      await import("@/integrations/supabase/auth-middleware");
    // ver a situação, o suporte também pode
    // a confirmação inclui a sessão: quem mexe na conexão ou na credencial ainda precisa ter entrado há pouco
    const { requireConfirmacao } = await import("@/lib/conta/confirmacao");
    const de = (fn: unknown) => (fn as { middlewares: unknown[] }).middlewares;
    expect(de(getWhatsAppStatus)[0]).toBe(requireSupabaseAuthOuSuporte);
    expect(de(switchWhatsAppProvider)[0]).toBe(requireConfirmacao);
    expect(de(updateMetaCredentials)[0]).toBe(requireConfirmacao);
  });
});
