/**
 * B2 (20261124003122): salvar, testar e remover a Meta pelo caminho REST (whatsapp.server.ts) gravam
 * a posse do número como estado explícito. A prova na Graph API é simulada (o módulo dela tem teste
 * próprio); aqui se confere o que fica gravado em cada resposta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const g = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  provar: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return g.admin;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/secrets.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/secrets.server")>()),
  encryptSecret: async (v: string) => `enc:${v}`,
  decryptSecret: async (v: string | null | undefined) =>
    v?.startsWith("enc:") ? v.slice(4) : null,
}));
vi.mock("@/lib/atendimento/posse-do-numero-meta.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/posse-do-numero-meta.server")>()),
  provarPosseDoNumeroMeta: (...a: unknown[]) => g.provar(...a),
}));

import {
  removeMeta,
  saveMetaCredentials,
  testMetaConnection,
} from "@/lib/atendimento/whatsapp.server";
import {
  ondeEstaONumeroRepetido,
  textoDoNumeroRepetido,
  TEXTO_NUMERO_DE_OUTRA_LOJA,
  TEXTO_NUMERO_EM_OUTRA_CONEXAO_DA_LOJA,
  TEXTO_NUMERO_REPETIDO_NAO_CONFERIDO,
  TEXTO_POSSE_DEIXOU_DE_CONFERIR,
  TEXTO_SEM_POSSE,
} from "@/lib/atendimento/posse-do-numero-meta.server";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const DONA = "dona-1";
const PN = "123456789012345";
const WABA = "998877665544";

const ERRO_DO_INDICE_DO_NUMERO = {
  code: "23505",
  message:
    'duplicate key value violates unique constraint "integration_providers_whatsapp_phone_number_id_unico"',
};

function banco(linhas: Record<string, unknown>[] = []) {
  g.admin = makeSupabaseMock(
    { integration_providers: linhas, whatsapp_audit_logs: [] },
    { gravar: true },
  );
  return g.admin;
}
const linha = () => g.admin!.tabelas.integration_providers![0] as Record<string, unknown>;

function linhaSalva(extra: Record<string, unknown> = {}) {
  return {
    id: "ip-1",
    shop_id: LOJA,
    provider: "cloud_api",
    kind: "whatsapp",
    enabled: true,
    config: { phone_number_id: PN, waba_id: WABA, state: "CONNECTED" },
    secret_refs: {},
    credentials_enc: { accessToken: "enc:token-salvo" },
    updated_at: null,
    phone_ownership_verified_at: null,
    phone_ownership_waba_id: null,
    phone_ownership_verified_by: null,
    ...extra,
  };
}

beforeEach(() => {
  g.provar.mockReset();
});

describe("salvar as credenciais da Meta", () => {
  it("prova com o token digitado e grava a posse (quando, WABA, quem); status PROVADA", async () => {
    banco();
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: "+55 61 9999-0000" });
    const status = await saveMetaCredentials(
      LOJA,
      { phoneNumberId: PN, wabaId: WABA, accessToken: "token-novo-12345" },
      DONA,
    );
    expect(g.provar).toHaveBeenCalledWith({
      phoneNumberId: PN,
      wabaId: WABA,
      accessToken: "token-novo-12345",
    });
    expect(linha()).toMatchObject({
      phone_ownership_waba_id: WABA,
      phone_ownership_verified_by: DONA,
      config: expect.objectContaining({ phone_number_id: PN, state: "CONNECTED" }),
    });
    expect(linha().phone_ownership_verified_at).toEqual(expect.any(String));
    expect(status.phoneOwnership).toMatchObject({ state: "PROVADA", wabaId: WABA });
    // o token não volta no status
    expect(JSON.stringify(status)).not.toContain("token-novo");
  });

  it("sem token novo, prova com o token já salvo (cifrado)", async () => {
    banco([linhaSalva()]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    await saveMetaCredentials(LOJA, { phoneNumberId: PN, wabaId: WABA }, DONA);
    expect(g.provar).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "token-salvo" }));
    expect(linha().phone_ownership_verified_by).toBe(DONA);
  });

  it.each([
    "nao_pertence",
    "token_invalido",
    "sem_permissao",
    "dados_incompletos",
    "indisponivel",
  ] as const)(
    "regra (a), sem prova (%s): recusa com o texto do motivo, não grava nada e a posse salva fica",
    async (motivo) => {
      const sb = banco([
        linhaSalva({
          config: { phone_number_id: "111111", waba_id: WABA },
          phone_ownership_verified_at: "2026-12-01T00:00:00Z",
          phone_ownership_waba_id: WABA,
          phone_ownership_verified_by: DONA,
        }),
      ]);
      g.provar.mockResolvedValue({ ok: false, motivo });
      await expect(
        saveMetaCredentials(
          LOJA,
          { phoneNumberId: PN, wabaId: WABA, accessToken: "token-novo-12345" },
          DONA,
        ),
      ).rejects.toThrow(TEXTO_SEM_POSSE[motivo]);
      expect(
        sb.chamadas.filter((c) => c.tabela === "integration_providers" && c.operacao !== "select"),
      ).toEqual([]);
      expect(linha().config).toEqual({ phone_number_id: "111111", waba_id: WABA });
      expect(linha()).toMatchObject({
        phone_ownership_verified_at: "2026-12-01T00:00:00Z",
        phone_ownership_waba_id: WABA,
        phone_ownership_verified_by: DONA,
      });
    },
  );
});

describe("número de exibição ao salvar de novo", () => {
  it("mesmo número e a Meta sem display: fica o anterior (o webhook o usa)", async () => {
    banco([
      linhaSalva({
        config: { phone_number_id: PN, waba_id: WABA, display_phone_number: "+55 61 9999-0000" },
      }),
    ]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    await saveMetaCredentials(LOJA, { phoneNumberId: PN, wabaId: WABA }, DONA);
    expect((linha().config as Record<string, unknown>).display_phone_number).toBe(
      "+55 61 9999-0000",
    );
  });

  it("número trocado e a Meta sem display: o do número antigo não fica", async () => {
    banco([
      linhaSalva({
        config: { phone_number_id: PN, waba_id: WABA, display_phone_number: "+55 61 9999-0000" },
      }),
    ]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    await saveMetaCredentials(LOJA, { phoneNumberId: "555555555555", wabaId: WABA }, DONA);
    expect((linha().config as Record<string, unknown>).display_phone_number).toBeUndefined();
  });
});

describe("linha antiga do painel (token só em secret_refs)", () => {
  const antiga = () =>
    linhaSalva({ credentials_enc: {}, secret_refs: { access_token: "token-legado" } });

  it("salvar sem redigitar prova com o token legado e o deixa cifrado", async () => {
    banco([antiga()]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    const status = await saveMetaCredentials(LOJA, { phoneNumberId: PN, wabaId: WABA }, DONA);
    expect(g.provar).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "token-legado" }));
    expect(status.phoneOwnership.state).toBe("PROVADA");
    expect(linha().credentials_enc).toEqual({ accessToken: "enc:token-legado" });
    // o texto puro sai de secret_refs na mesma gravação
    expect(linha().secret_refs).toEqual({});
  });

  it("App Secret cifrado já salvo vence o legado de secret_refs, que só sai", async () => {
    banco([
      linhaSalva({
        credentials_enc: { appSecret: "enc:segredo-do-app-atual" },
        secret_refs: {
          access_token: "token-legado",
          app_secret: "segredo-antigo",
          verify_token: "vt",
        },
      }),
    ]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    await saveMetaCredentials(LOJA, { phoneNumberId: PN, wabaId: WABA }, DONA);
    expect(linha().credentials_enc).toEqual({
      accessToken: "enc:token-legado",
      appSecret: "enc:segredo-do-app-atual",
    });
    expect(linha().secret_refs).toEqual({ verify_token: "vt" });
  });

  it("primeira configuração: outra aba criou a linha antes, nada é gravado e pede para tentar de novo", async () => {
    g.admin = makeSupabaseMock(
      { integration_providers: [], whatsapp_audit_logs: [] },
      {
        gravar: true,
        erros: {
          "integration_providers.insert": {
            code: "23505",
            message:
              'duplicate key value violates unique constraint "integration_providers_shop_id_kind_provider_key"',
          },
        },
      },
    );
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    await expect(
      saveMetaCredentials(
        LOJA,
        {
          phoneNumberId: PN,
          wabaId: WABA,
          accessToken: "token-novo-12345",
        },
        DONA,
      ),
    ).rejects.toThrow("mudou enquanto a conferência rodava");
  });

  it.each([
    [
      "linha da própria loja criada por outra aba (duplo clique)",
      LOJA,
      "mudou enquanto a conferência rodava",
    ],
    ["número de fato em outra loja", "loja-de-outra-dona", TEXTO_NUMERO_DE_OUTRA_LOJA],
  ])("23505 do índice do número no primeiro salvar, %s", async (_caso, dona, mensagem) => {
    g.admin = makeSupabaseMock(
      { integration_providers: [], whatsapp_audit_logs: [] },
      { gravar: true, erros: { "integration_providers.insert": ERRO_DO_INDICE_DO_NUMERO } },
    );
    g.provar.mockImplementation(async () => {
      // enquanto a Meta respondia, outra gravação pôs o número numa linha
      g.admin!.tabelas.integration_providers!.push({
        id: "ip-da-outra-gravacao",
        shop_id: dona,
        provider: "cloud_api",
        kind: "whatsapp",
        config: { phone_number_id: PN },
      });
      return { ok: true, wabaId: WABA, displayPhoneNumber: null };
    });
    const erro = await saveMetaCredentials(
      LOJA,
      { phoneNumberId: PN, wabaId: WABA, accessToken: "token-novo-12345" },
      DONA,
    ).catch((e: Error) => e);
    expect((erro as Error).message).toContain(mensagem);
    expect((erro as Error).message).not.toContain("loja-de-outra-dona");
  });

  it.each([
    [
      "conexão de outro provedor da própria loja",
      LOJA,
      "outro-provedor",
      TEXTO_NUMERO_EM_OUTRA_CONEXAO_DA_LOJA,
    ],
    ["linha da Meta de outra loja", "loja-de-outra-dona", "cloud_api", TEXTO_NUMERO_DE_OUTRA_LOJA],
  ])(
    "23505 do índice do número ao trocar o número, %s: diz onde está (não pede para tentar de novo)",
    async (_caso, dona, provider, mensagem) => {
      g.admin = makeSupabaseMock(
        {
          integration_providers: [
            linhaSalva(),
            {
              id: "ip-outra",
              shop_id: dona,
              provider,
              kind: "whatsapp",
              config: { phone_number_id: "777777777777" },
            },
          ],
          whatsapp_audit_logs: [],
        },
        { gravar: true, erros: { "integration_providers.update": ERRO_DO_INDICE_DO_NUMERO } },
      );
      g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
      await expect(
        saveMetaCredentials(LOJA, { phoneNumberId: "777777777777", wabaId: WABA }, DONA),
      ).rejects.toThrow(mensagem);
    },
  );

  it("23505 do índice do número e a colisão já desfeita: pede para tentar de novo, sem acusar outra empresa", async () => {
    g.admin = makeSupabaseMock(
      { integration_providers: [], whatsapp_audit_logs: [] },
      { gravar: true, erros: { "integration_providers.insert": ERRO_DO_INDICE_DO_NUMERO } },
    );
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    const erro = await saveMetaCredentials(
      LOJA,
      { phoneNumberId: PN, wabaId: WABA, accessToken: "token-novo-12345" },
      DONA,
    ).catch((e: Error) => e);
    expect((erro as Error).message).toContain("mudou enquanto a conferência rodava");
    expect((erro as Error).message).not.toContain("outra empresa");
  });

  it("23505 do índice do número com a releitura falhando: não afirma onde está e pede para tentar depois", async () => {
    g.admin = makeSupabaseMock(
      { integration_providers: [], whatsapp_audit_logs: [] },
      {
        gravar: true,
        erros: {
          "integration_providers.insert": ERRO_DO_INDICE_DO_NUMERO,
          "integration_providers.select": { message: "falha de leitura" },
        },
      },
    );
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    // getMetaProviderRow também lê a tabela: o erro de leitura derruba o salvar antes do insert, então
    // o desfecho "não conferido" é provado direto na releitura
    expect(await ondeEstaONumeroRepetido(g.admin as never, LOJA, PN, null)).toBe("nao_conferido");
    expect(textoDoNumeroRepetido("nao_conferido", "tente de novo")).toBe(
      TEXTO_NUMERO_REPETIDO_NAO_CONFERIDO,
    );
    expect(TEXTO_NUMERO_REPETIDO_NAO_CONFERIDO).not.toContain("outra empresa");
  });

  it("App Secret legado vira cifrado e o verify_token fica em secret_refs", async () => {
    banco([
      linhaSalva({
        credentials_enc: {},
        secret_refs: {
          access_token: "token-legado",
          app_secret: "segredo-do-app-legado",
          verify_token: "vt",
        },
      }),
    ]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    await saveMetaCredentials(LOJA, { phoneNumberId: PN, wabaId: WABA }, DONA);
    expect(linha().credentials_enc).toEqual({
      accessToken: "enc:token-legado",
      appSecret: "enc:segredo-do-app-legado",
    });
    expect(linha().secret_refs).toEqual({ verify_token: "vt" });
  });

  it("testar prova com o token legado", async () => {
    banco([antiga()]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    const status = await testMetaConnection(LOJA, DONA);
    expect(g.provar).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "token-legado" }));
    expect(status.phoneOwnership.state).toBe("PROVADA");
  });

  it("envelope que não decifra não cai no token legado", async () => {
    banco([
      linhaSalva({
        credentials_enc: { accessToken: "quebrado" },
        secret_refs: { access_token: "token-legado" },
      }),
    ]);
    await expect(testMetaConnection(LOJA, DONA)).rejects.toThrow("META_NOT_CONFIGURED");
    expect(g.provar).not.toHaveBeenCalled();
  });
});

describe("testar a conexão", () => {
  it("provado: grava a posse nova (a linha de hoje sai de 'a confirmar')", async () => {
    banco([linhaSalva()]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    const status = await testMetaConnection(LOJA, DONA);
    expect(status.phoneOwnership.state).toBe("PROVADA");
    expect(linha()).toMatchObject({
      phone_ownership_waba_id: WABA,
      phone_ownership_verified_by: DONA,
    });
  });

  it("a Meta diz que o número não está mais no WABA: a posse cai e o webhook para de entregar", async () => {
    banco([
      linhaSalva({
        phone_ownership_verified_at: "2026-12-01T00:00:00Z",
        phone_ownership_waba_id: WABA,
        phone_ownership_verified_by: DONA,
      }),
    ]);
    g.provar.mockResolvedValue({ ok: false, motivo: "nao_pertence" });
    const status = await testMetaConnection(LOJA, DONA);
    expect(status.state).toBe("ERROR");
    // o que a dona vê: o número deixou de ser reconhecido na conta salva, e o que fazer
    expect(status.errorMessage).toBe(TEXTO_POSSE_DEIXOU_DE_CONFERIR);
    expect(status.errorMessage).toContain("deixou de reconhecer este número");
    expect(status.phoneOwnership.state).toBe("A_CONFIRMAR");
    expect(linha()).toMatchObject({
      phone_ownership_verified_at: null,
      phone_ownership_waba_id: null,
      phone_ownership_verified_by: null,
    });
  });

  it.each([
    ["token_invalido", "TOKEN_EXPIRED"],
    ["dados_incompletos", "ERROR"],
  ] as const)(
    "recusa da Meta (%s): o estado vira %s e a posse fica (é do número, não do token)",
    async (motivo, estado) => {
      banco([
        linhaSalva({
          phone_ownership_verified_at: "2026-12-01T00:00:00Z",
          phone_ownership_waba_id: WABA,
          phone_ownership_verified_by: DONA,
        }),
      ]);
      g.provar.mockResolvedValue({ ok: false, motivo });
      const status = await testMetaConnection(LOJA, DONA);
      expect(status.state).toBe(estado);
      expect(status.errorMessage).toBe(TEXTO_SEM_POSSE[motivo]);
      expect(status.phoneOwnership.state).toBe("PROVADA");
      expect(linha()).toMatchObject({
        phone_ownership_verified_at: "2026-12-01T00:00:00Z",
        phone_ownership_waba_id: WABA,
        phone_ownership_verified_by: DONA,
      });
    },
  );

  it.each(["indisponivel", "sem_permissao"] as const)(
    "%s: a posse que havia fica (não diz de quem é o número)",
    async (motivo) => {
      banco([
        linhaSalva({
          phone_ownership_verified_at: "2026-12-01T00:00:00Z",
          phone_ownership_waba_id: WABA,
        }),
      ]);
      g.provar.mockResolvedValue({ ok: false, motivo });
      const status = await testMetaConnection(LOJA, DONA);
      expect(status.state).toBe("ERROR");
      expect(status.errorMessage).toBe(TEXTO_SEM_POSSE[motivo]);
      expect(linha().phone_ownership_verified_at).toBe("2026-12-01T00:00:00Z");
    },
  );
});

describe("a linha muda enquanto a Meta responde", () => {
  it("testar: removida no meio do teste, não volta o número antigo provado", async () => {
    banco([linhaSalva({ updated_at: "2026-12-01T00:00:00Z" })]);
    g.provar.mockImplementation(async () => {
      // outra aba removeu a Meta enquanto a Graph API respondia (o gatilho renova updated_at)
      Object.assign(linha(), {
        config: { state: "NOT_CONFIGURED" },
        enabled: false,
        updated_at: "2026-12-01T00:00:05Z",
      });
      return { ok: true, wabaId: WABA, displayPhoneNumber: null };
    });
    await expect(testMetaConnection(LOJA, DONA)).rejects.toThrow("Nada foi gravado");
    expect(linha()).toMatchObject({
      config: { state: "NOT_CONFIGURED" },
      enabled: false,
      phone_ownership_verified_at: null,
    });
  });

  it("salvar: outra tela salvou no meio da prova, a gravação antiga não cobre", async () => {
    banco([linhaSalva({ updated_at: "2026-12-01T00:00:00Z" })]);
    g.provar.mockImplementation(async () => {
      Object.assign(linha(), {
        config: { phone_number_id: "555555555555", waba_id: WABA },
        updated_at: "2026-12-01T00:00:05Z",
      });
      return { ok: true, wabaId: WABA, displayPhoneNumber: null };
    });
    await expect(
      saveMetaCredentials(LOJA, { phoneNumberId: PN, wabaId: WABA }, DONA),
    ).rejects.toThrow("Nada foi gravado");
    expect(linha().config).toEqual({ phone_number_id: "555555555555", waba_id: WABA });
  });

  it("sem mudança no meio, a gravação condicionada vale", async () => {
    banco([linhaSalva({ updated_at: "2026-12-01T00:00:00Z" })]);
    g.provar.mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: null });
    const status = await testMetaConnection(LOJA, DONA);
    expect(status.phoneOwnership.state).toBe("PROVADA");
  });
});

describe("remover a Meta", () => {
  it("apaga a posse e libera o número", async () => {
    banco([
      linhaSalva({
        phone_ownership_verified_at: "2026-12-01T00:00:00Z",
        phone_ownership_waba_id: WABA,
        phone_ownership_verified_by: DONA,
      }),
    ]);
    await removeMeta(LOJA, DONA);
    expect(linha()).toMatchObject({
      config: { state: "NOT_CONFIGURED" },
      enabled: false,
      phone_ownership_verified_at: null,
      phone_ownership_waba_id: null,
      phone_ownership_verified_by: null,
    });
  });
});
