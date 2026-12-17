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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  getEvolutionStatus: (...a: unknown[]) => estado.vivo(...a),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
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
          whatsapp_instance_name: "inst-loja",
        },
      ],
      integration_providers: [
        {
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

beforeEach(() => {
  estado.vivo.mockReset();
  estado.admin = null;
});

describe("status do WhatsApp", () => {
  it("nunca devolve segredos nem o verify_token legado ao navegador", async () => {
    estado.vivo.mockResolvedValue({ state: "CONNECTED" });
    const r = await chamar(getWhatsAppStatus, { shopId: LOJA }, banco());
    expect(r.providers).toEqual([
      {
        provider: "cloud_api",
        kind: "whatsapp",
        enabled: true,
        config: { phone_number_id: "pn-1", waba_id: "waba-1" },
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
    expect(linha.secret_refs).toMatchObject({
      access_token: "segredo-meta",
      verify_token: "legado",
    });
    expect(linha.config).toEqual({ phone_number_id: "pn-novo", waba_id: "waba-1" });
    // o que volta ao navegador não carrega nenhum segredo
    expect(r).toEqual({ ok: true });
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
    const { requireSupabaseAuth } = await import("@/integrations/supabase/auth-middleware");
    for (const [nome, fn] of Object.entries({
      getWhatsAppStatus,
      switchWhatsAppProvider,
      updateMetaCredentials,
    })) {
      expect((fn as unknown as { middlewares: unknown[] }).middlewares, nome).toContain(
        requireSupabaseAuth,
      );
    }
  });
});
