/**
 * Regressão da ORDEM de finalizarMetaEmbeddedSignup: a gravação da conexão só
 * pode acontecer DEPOIS dos efeitos externos (prova de posse e subscribed_apps).
 * Se um passo externo falha, nada é gravado — a conexão anterior fica intacta.
 * Esta garantia foi o ponto das auditorias adversariais (Codex + DeepSeek).
 *
 * A server fn roda de verdade; só os passos de rede da Meta, o plano, os segredos
 * e o banco são simulados.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const PN = "123456789012345";
const WABA = "998877665544";

const g = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  provar: vi.fn(),
  trocar: vi.fn(),
  inscrever: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: unknown) => {
        validar =
          typeof v === "function"
            ? (v as (d: unknown) => unknown)
            : (d) => (v as { parse: (d: unknown) => unknown }).parse(d);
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return g.admin;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/secrets.server", () => ({ encryptSecret: async (v: string) => `enc:${v}` }));
vi.mock("@/lib/loja/plano-em-dia.server", () => ({ exigirPlanoEmDia: vi.fn(async () => {}) }));
vi.mock("@/lib/atendimento/posse-do-numero-meta.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/posse-do-numero-meta.server")>()),
  provarPosseDoNumeroMeta: (...a: unknown[]) => g.provar(...a),
}));
vi.mock("@/lib/atendimento/embedded-signup.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/embedded-signup.server")>()),
  trocarCodePorToken: (...a: unknown[]) => g.trocar(...a),
  inscreverAppNoWaba: (...a: unknown[]) => g.inscrever(...a),
}));

import { finalizarMetaEmbeddedSignup } from "@/lib/atendimento/embedded-signup.functions";

type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (data: unknown) =>
  (finalizarMetaEmbeddedSignup as unknown as Fn)({
    data,
    context: { userId: "dona-1", supabase: g.admin },
  });

const ENTRADA = { shopId: LOJA, code: "AQD-code", phoneNumberId: PN, wabaId: WABA };

function banco(dono = true, linhas: Record<string, unknown>[] = []) {
  g.admin = makeSupabaseMock(
    { integration_providers: linhas },
    { gravar: true, rpc: { is_shop_primary_owner: () => dono } },
  );
  return g.admin;
}

/** Gravações (não-select) em integration_providers. */
const gravacoes = () =>
  g.admin!.chamadas.filter((c) => c.tabela === "integration_providers" && c.operacao !== "select");

beforeEach(() => {
  process.env.META_APP_ID = "app-123";
  process.env.META_APP_SECRET = "secret-institucional-xyz";
  delete process.env.META_GRAPH_VERSION;
  g.trocar.mockReset().mockResolvedValue({ ok: true, businessToken: "EAAB-tok" });
  g.inscrever.mockReset().mockResolvedValue({ ok: true });
  g.provar
    .mockReset()
    .mockResolvedValue({ ok: true, wabaId: WABA, displayPhoneNumber: "+55 61 99999-0000" });
});

describe("finalizarMetaEmbeddedSignup: grava só depois dos efeitos externos", () => {
  it("caminho feliz: prova posse, inscreve e grava a linha cloud_api da loja", async () => {
    banco();
    await expect(chamar(ENTRADA)).resolves.toEqual({ ok: true });
    expect(g.inscrever).toHaveBeenCalledTimes(1);
    const linhas = g.admin!.tabelas.integration_providers!;
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      shop_id: LOJA,
      provider: "cloud_api",
      kind: "whatsapp",
      enabled: true,
      phone_ownership_waba_id: WABA,
    });
  });

  it("subscribed_apps falha: lança e NÃO grava (conexão anterior fica intacta)", async () => {
    banco();
    g.inscrever.mockResolvedValue({ ok: false, motivo: "nao_inscrito" });
    await expect(chamar(ENTRADA)).rejects.toThrow();
    expect(gravacoes()).toEqual([]);
    expect(g.admin!.tabelas.integration_providers).toHaveLength(0);
  });

  it("posse não provada: lança antes de inscrever e antes de gravar", async () => {
    banco();
    g.provar.mockResolvedValue({ ok: false, motivo: "nao_pertence" });
    await expect(chamar(ENTRADA)).rejects.toThrow();
    expect(g.inscrever).not.toHaveBeenCalled();
    expect(gravacoes()).toEqual([]);
  });

  it("troca do code falha: lança antes de qualquer outro efeito ou gravação", async () => {
    banco();
    g.trocar.mockResolvedValue({ ok: false, motivo: "codigo_invalido" });
    await expect(chamar(ENTRADA)).rejects.toThrow();
    expect(g.provar).not.toHaveBeenCalled();
    expect(g.inscrever).not.toHaveBeenCalled();
    expect(gravacoes()).toEqual([]);
  });

  it("não-dono: recusa com prefixo forbidden, sem efeito externo nem gravação", async () => {
    banco(false);
    await expect(chamar(ENTRADA)).rejects.toThrow("forbidden");
    expect(g.trocar).not.toHaveBeenCalled();
    expect(g.inscrever).not.toHaveBeenCalled();
    expect(gravacoes()).toEqual([]);
  });
});
