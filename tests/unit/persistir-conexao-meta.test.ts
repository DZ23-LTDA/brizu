/**
 * Gravação compartilhada da conexão Meta Cloud (helper extraído de
 * updateMetaCredentials, também usado pelo Cadastro Incorporado): insert,
 * update com trava otimista em updated_at e colisão de número traduzida para a
 * tela sem vazar outra loja. Banco simulado por makeSupabaseMock.
 */
import { describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistirConexaoMetaCloud } from "@/lib/atendimento/persistir-conexao-meta.server";
import {
  TEXTO_NUMERO_DE_OUTRA_LOJA,
  TEXTO_NUMERO_EM_OUTRA_CONEXAO_DA_LOJA,
} from "@/lib/atendimento/posse-do-numero-meta.server";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const OUTRA_LOJA = "11111111-2222-3333-4444-555555555555";
const PN = "123456789012345";
const WABA = "998877665544";

const ERRO_INDICE_NUMERO = {
  code: "23505",
  message:
    'duplicate key value violates unique constraint "integration_providers_whatsapp_phone_number_id_unico"',
};
const ERRO_INDICE_LINHA = {
  code: "23505",
  message:
    'duplicate key value violates unique constraint "integration_providers_shop_id_kind_provider_key"',
};

const camposNovos = () => ({
  config: { phone_number_id: PN, waba_id: WABA, display_phone_number: "+55 61 99999-0000" },
  credentials_enc: { accessToken: "enc:token-do-negocio" },
  enabled: true,
  phone_ownership_verified_at: "2026-12-30T10:00:00Z",
  phone_ownership_waba_id: WABA,
  phone_ownership_verified_by: "dona-1",
});

function banco(
  linhas: Record<string, unknown>[] = [],
  erros?: Record<string, { code?: string; message: string }>,
) {
  return makeSupabaseMock(
    { integration_providers: linhas },
    { gravar: true, ...(erros ? { erros } : {}) },
  );
}

describe("persistirConexaoMetaCloud", () => {
  it("primeira gravação (existing null): insere a linha cloud_api da loja", async () => {
    const sb = banco();
    const r = await persistirConexaoMetaCloud(sb as never, {
      shopId: LOJA,
      phoneNumberId: PN,
      existing: null,
      campos: camposNovos(),
    });
    expect(r).toEqual({ ok: true });
    const linhas = sb.tabelas.integration_providers!;
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      shop_id: LOJA,
      provider: "cloud_api",
      kind: "whatsapp",
      enabled: true,
      phone_ownership_waba_id: WABA,
      config: { phone_number_id: PN },
    });
  });

  it("linha existente, updated_at bate: atualiza", async () => {
    const sb = banco([
      {
        id: "ip-1",
        shop_id: LOJA,
        provider: "cloud_api",
        kind: "whatsapp",
        config: { phone_number_id: "antigo" },
        updated_at: "2026-12-01T00:00:00Z",
      },
    ]);
    const r = await persistirConexaoMetaCloud(sb as never, {
      shopId: LOJA,
      phoneNumberId: PN,
      existing: { id: "ip-1", updated_at: "2026-12-01T00:00:00Z" },
      campos: camposNovos(),
    });
    expect(r).toEqual({ ok: true });
    expect(
      (sb.tabelas.integration_providers![0]!.config as Record<string, unknown>).phone_number_id,
    ).toBe(PN);
  });

  it("updated_at mudou no meio (0 linhas afetadas): não grava e pede para tentar de novo", async () => {
    const sb = banco([
      {
        id: "ip-1",
        shop_id: LOJA,
        provider: "cloud_api",
        kind: "whatsapp",
        config: { phone_number_id: "antigo" },
        updated_at: "2026-12-02T00:00:00Z", // já renovado por outra aba
      },
    ]);
    await expect(
      persistirConexaoMetaCloud(sb as never, {
        shopId: LOJA,
        phoneNumberId: PN,
        existing: { id: "ip-1", updated_at: "2026-12-01T00:00:00Z" },
        campos: camposNovos(),
      }),
    ).rejects.toThrow("mudou enquanto a conferência rodava");
    // nada foi gravado
    expect(
      (sb.tabelas.integration_providers![0]!.config as Record<string, unknown>).phone_number_id,
    ).toBe("antigo");
  });

  it("updated_at null (linha nunca tocada): a trava usa is null e grava", async () => {
    const sb = banco([
      {
        id: "ip-1",
        shop_id: LOJA,
        provider: "cloud_api",
        kind: "whatsapp",
        config: { phone_number_id: "antigo" },
        updated_at: null,
      },
    ]);
    const r = await persistirConexaoMetaCloud(sb as never, {
      shopId: LOJA,
      phoneNumberId: PN,
      existing: { id: "ip-1", updated_at: null },
      campos: camposNovos(),
    });
    expect(r).toEqual({ ok: true });
  });

  it("23505 do índice do número e o número está em OUTRA loja: texto de outra empresa, sem vazar o id dela", async () => {
    const sb = banco(
      [
        {
          id: "ip-1",
          shop_id: LOJA,
          provider: "cloud_api",
          kind: "whatsapp",
          config: { phone_number_id: "antigo" },
          updated_at: "2026-12-01T00:00:00Z",
        },
        {
          id: "ip-outra",
          shop_id: OUTRA_LOJA,
          provider: "cloud_api",
          kind: "whatsapp",
          config: { phone_number_id: PN },
        },
      ],
      { "integration_providers.update": ERRO_INDICE_NUMERO },
    );
    const erro = await persistirConexaoMetaCloud(sb as never, {
      shopId: LOJA,
      phoneNumberId: PN,
      existing: { id: "ip-1", updated_at: "2026-12-01T00:00:00Z" },
      campos: camposNovos(),
    }).catch((e: Error) => e);
    expect((erro as Error).message).toBe(TEXTO_NUMERO_DE_OUTRA_LOJA);
    expect((erro as Error).message).not.toContain(OUTRA_LOJA);
  });

  it("23505 do índice do número numa conexão de outro provedor DA MESMA loja: pede para remover aquela conexão", async () => {
    const sb = banco(
      [
        {
          id: "ip-1",
          shop_id: LOJA,
          provider: "cloud_api",
          kind: "whatsapp",
          config: { phone_number_id: "antigo" },
          updated_at: "2026-12-01T00:00:00Z",
        },
        {
          id: "ip-evo",
          shop_id: LOJA,
          provider: "evolution",
          kind: "whatsapp",
          config: { phone_number_id: PN },
        },
      ],
      { "integration_providers.update": ERRO_INDICE_NUMERO },
    );
    await expect(
      persistirConexaoMetaCloud(sb as never, {
        shopId: LOJA,
        phoneNumberId: PN,
        existing: { id: "ip-1", updated_at: "2026-12-01T00:00:00Z" },
        campos: camposNovos(),
      }),
    ).rejects.toThrow(TEXTO_NUMERO_EM_OUTRA_CONEXAO_DA_LOJA);
  });

  it("23505 da chave (shop_id,kind,provider): outra aba criou a linha; pede para tentar de novo", async () => {
    const sb = banco([], { "integration_providers.insert": ERRO_INDICE_LINHA });
    await expect(
      persistirConexaoMetaCloud(sb as never, {
        shopId: LOJA,
        phoneNumberId: PN,
        existing: null,
        campos: camposNovos(),
      }),
    ).rejects.toThrow("mudou enquanto a conferência rodava");
  });
});
