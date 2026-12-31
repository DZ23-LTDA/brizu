/**
 * Conexão do WhatsApp e campanhas são da GESTÃO da loja (decisão do
 * orquestrador de 02/12/2026, junto com a retirada de /admin/whatsapp e
 * /admin/mensagens da recepção no commit a3b3ae7). O servidor tem de recusar a
 * recepção mesmo que ela chame as server functions direto, sem a tela.
 *
 * As RPCs de papel são simuladas como as definições do banco (a mesma pessoa
 * passa ou não conforme o papel na loja), então o teste cai se uma função
 * voltar a conferir com a RPC errada (is_shop_staff ou is_shop_member deixam a
 * recepção passar; is_shop_owner barra o gerente):
 *   - is_shop_primary_owner: só a dona (shops.owner_id);
 *   - is_shop_owner: dona e admin;
 *   - is_shop_manager: dona, admin e gerente;
 *   - is_shop_staff: dona, admin, gerente e recepção;
 *   - is_shop_member: todos, inclusive o profissional.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  vivo: vi.fn(),
  criar: vi.fn(),
  desconectar: vi.fn(),
  // RPC de disparo do banco (dz23_start_whatsapp_campaign): a prova SQL cobre
  // consentimento, idempotência e o portão dela; aqui, quem chega até ela
  disparo: vi.fn(),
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
// objeto fixo que repassa ao banco simulado da vez (sem getter no módulo)
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy(
    {},
    {
      get: (_alvo, chave) => {
        const atual = estado.admin as unknown as Record<string | symbol, unknown>;
        const v = atual[chave];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(atual) : v;
      },
    },
  ),
}));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  getEvolutionStatus: (...a: unknown[]) => estado.vivo(...a),
  createEvolutionInstance: (...a: unknown[]) => estado.criar(...a),
  refreshEvolutionQr: (...a: unknown[]) => estado.criar(...a),
  disconnectEvolution: (...a: unknown[]) => estado.desconectar(...a),
  // como a do módulo (provada em evolution-instance-self-heal.test.ts)
  categoriaFalhaWebhook: (e: { status?: number; message?: string }) =>
    typeof e?.status === "number"
      ? `provedor_${e.status}`
      : e?.message?.startsWith("EVOLUTION_OPERATION_IN_PROGRESS")
        ? "operacao_em_andamento"
        : "falha_desconhecida",
}));

import { getWhatsAppStatus } from "@/lib/atendimento/whatsapp-hub.functions";
import {
  evolutionConnect,
  evolutionLogout,
  evolutionStatus,
} from "@/lib/atendimento/evolution.functions";
import {
  contarPublicoDaCampanha,
  createCampaign,
  listCampaigns,
  startCampaign,
} from "@/lib/clientes/campaigns.functions";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const OUTRA = "7b1d8e2c-1111-4c1c-8350-96920ad25824";
const CAMPANHA = "c0ffee00-0000-4000-8000-000000000001";
const CAMPANHA_OUTRA = "c0ffee00-0000-4000-8000-000000000002";

type Papel = "dona" | "admin" | "gerente" | "recepcao" | "profissional";
const PAPEIS: Record<Papel, string> = {
  dona: "u-dona",
  admin: "u-admin",
  gerente: "u-gerente",
  recepcao: "u-recepcao",
  profissional: "u-profissional",
};
const PAPEL_NA_LOJA: Record<string, string> = {
  "u-admin": "admin",
  "u-gerente": "manager",
  "u-recepcao": "reception",
  "u-profissional": "professional",
};

// RPCs de papel como no banco: a pessoa só tem papel na LOJA (nunca na OUTRA)
function rpcDePapel(aceitos: string[], incluiDona: boolean) {
  return (a: unknown) => {
    const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
    if (_shop_id !== LOJA) return false;
    if (_user_id === PAPEIS.dona) return incluiDona;
    return aceitos.includes(PAPEL_NA_LOJA[_user_id] ?? "");
  };
}
const RPCS = {
  is_shop_primary_owner: rpcDePapel([], true),
  is_shop_owner: rpcDePapel(["owner", "admin"], true),
  is_shop_manager: rpcDePapel(["owner", "admin", "manager"], true),
  is_shop_staff: rpcDePapel(["owner", "admin", "manager", "reception"], true),
  is_shop_member: rpcDePapel(["owner", "admin", "manager", "reception", "professional"], true),
  dz23_plan_state: () => [{ access: "FULL" }],
  brizu_campanha_publico: () => [{ vao_receber: 2, pulados_recentes: 1 }],
};

function banco(erros?: Record<string, { message: string }>) {
  return makeSupabaseMock(
    {
      shops: [
        {
          id: LOJA,
          owner_id: PAPEIS.dona,
          whatsapp_status: "connected",
          active_whatsapp_provider: "evolution",
          whatsapp_instance_name: "dz23_3a674076695b4c1c83509692",
        },
      ],
      integration_providers: [],
      whatsapp_campaigns: [
        {
          id: CAMPANHA,
          shop_id: LOJA,
          name: "Promo",
          message: "Oi",
          status: "draft",
          whatsapp_campaign_recipients: [],
        },
        {
          id: CAMPANHA_OUTRA,
          shop_id: OUTRA,
          name: "Alheia",
          message: "Oi",
          status: "draft",
          whatsapp_campaign_recipients: [],
        },
      ],
      whatsapp_campaign_recipients: [],
      clients: [
        { id: "cli-1", shop_id: LOJA, phone: "5511900000001" },
        { id: "cli-2", shop_id: LOJA, phone: "5511900000002" },
      ],
    },
    {
      gravar: true,
      padroes: { whatsapp_campaigns: { whatsapp_campaign_recipients: [] } },
      rpc: { ...RPCS, dz23_start_whatsapp_campaign: (a: unknown) => estado.disparo(a) },
      erros,
    },
  );
}

let sb: ReturnType<typeof banco>;
type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, papel: Papel, data: unknown) =>
  (fn as Fn)({ data, context: { supabase: sb, userId: PAPEIS[papel] } });

beforeEach(() => {
  sb = banco();
  estado.admin = sb;
  estado.vivo.mockReset().mockResolvedValue({ state: "CONNECTED" });
  estado.criar.mockReset().mockResolvedValue({
    state: "QR_PENDING",
    instanceName: "dz23_3a674076695b4c1c83509692",
    qrCode: "qr-base64",
  });
  estado.desconectar.mockReset().mockResolvedValue({ state: "DISCONNECTED" });
  estado.disparo.mockReset().mockReturnValue([{ queued_count: 2, should_process: true }]);
});

describe("status da conexão do WhatsApp (/admin/whatsapp)", () => {
  it.each(["recepcao", "profissional"] as const)("%s é recusado no servidor", async (papel) => {
    await expect(chamar(getWhatsAppStatus, papel, { shopId: LOJA })).rejects.toThrow("forbidden");
    await expect(chamar(evolutionStatus, papel, { shopId: LOJA })).resolves.toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(estado.vivo).not.toHaveBeenCalled();
  });

  it.each(["dona", "admin", "gerente"] as const)("%s lê o status", async (papel) => {
    const r = (await chamar(getWhatsAppStatus, papel, { shopId: LOJA })) as { status: string };
    expect(r.status).toBe("connected");
    const e = (await chamar(evolutionStatus, papel, { shopId: LOJA })) as { ok: boolean };
    expect(e.ok).toBe(true);
  });

  it("gerente de outra loja é recusado", async () => {
    await expect(chamar(getWhatsAppStatus, "gerente", { shopId: OUTRA })).rejects.toThrow(
      "forbidden",
    );
  });
});

describe("conectar (QR) e desconectar o número", () => {
  it.each(["recepcao", "profissional"] as const)(
    "%s é recusado e nada chega ao provedor",
    async (papel) => {
      await expect(chamar(evolutionConnect, papel, { shopId: LOJA })).resolves.toEqual({
        ok: false,
        error: "forbidden",
      });
      await expect(chamar(evolutionLogout, papel, { shopId: LOJA })).resolves.toEqual({
        ok: false,
        error: "forbidden",
      });
      expect(estado.criar).not.toHaveBeenCalled();
      expect(estado.desconectar).not.toHaveBeenCalled();
    },
  );

  it("sem EVOLUTION_API_URL/KEY no servidor: nem tenta, e diz que não está configurado", async () => {
    vi.stubEnv("EVOLUTION_API_URL", "");
    vi.stubEnv("EVOLUTION_API_KEY", "");
    try {
      await expect(chamar(evolutionConnect, "dona", { shopId: LOJA })).resolves.toEqual({
        ok: false,
        error: "WhatsApp (Evolution) não configurado neste servidor.",
      });
      expect(estado.criar).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("falha ao conectar: a tela recebe texto neutro, nunca o erro bruto do provedor", async () => {
    vi.stubEnv("EVOLUTION_API_URL", "https://evolution.teste.invalid");
    vi.stubEnv("EVOLUTION_API_KEY", "chave-de-teste");
    try {
      estado.criar.mockRejectedValueOnce(
        Object.assign(new Error("Evolution /webhook/set 500: Bearer segredo-do-webhook"), {
          status: 500,
        }),
      );
      const r = (await chamar(evolutionConnect, "dona", { shopId: LOJA })) as {
        ok: boolean;
        error: string;
      };
      expect(r).toEqual({
        ok: false,
        error: "Não foi possível conectar o WhatsApp agora. Tente de novo em instantes.",
      });
      estado.criar.mockRejectedValueOnce(
        new Error("EVOLUTION_OPERATION_IN_PROGRESS:delete_in_progress"),
      );
      const r2 = (await chamar(evolutionConnect, "dona", { shopId: LOJA })) as { error: string };
      expect(r2.error).toMatch(/Outra operação do WhatsApp está em andamento/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a dona conecta (recebe o QR) e desconecta", async () => {
    vi.stubEnv("EVOLUTION_API_URL", "https://evolution.teste.invalid");
    vi.stubEnv("EVOLUTION_API_KEY", "chave-de-teste");
    try {
      const c = (await chamar(evolutionConnect, "dona", { shopId: LOJA })) as {
        ok: boolean;
        qr: { base64?: string };
      };
      expect(c.ok).toBe(true);
      expect(c.qr.base64).toBe("qr-base64");
      const d = (await chamar(evolutionLogout, "dona", { shopId: LOJA })) as { ok: boolean };
      expect(d.ok).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("campanhas em massa (/admin/mensagens)", () => {
  const nova = { shopId: LOJA, name: "Black Friday", message: "Desconto" };

  it.each(["recepcao", "profissional"] as const)(
    "%s não cria, não lista e não dispara",
    async (papel) => {
      await expect(chamar(createCampaign, papel, nova)).rejects.toThrow("forbidden");
      await expect(chamar(listCampaigns, papel, { shopId: LOJA })).rejects.toThrow("forbidden");
      await expect(chamar(startCampaign, papel, { campaignId: CAMPANHA })).rejects.toThrow(
        "forbidden",
      );
      // nada gravado e a RPC de disparo nem foi chamada
      expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
      expect(estado.disparo).not.toHaveBeenCalled();
      expect(sb.tabelas.whatsapp_campaigns).toHaveLength(2);
    },
  );

  it("recepção recebe recusa, não o status da campanha (portão antes de tudo)", async () => {
    sb.tabelas.whatsapp_campaigns![0]!.status = "queued";
    await expect(chamar(startCampaign, "recepcao", { campaignId: CAMPANHA })).rejects.toThrow(
      "forbidden",
    );
  });

  it("gerente cria e lista campanhas da loja", async () => {
    const criada = (await chamar(createCampaign, "gerente", nova)) as { name: string };
    expect(criada.name).toBe("Black Friday");
    expect(sb.tabelas.whatsapp_campaigns).toHaveLength(3);
    const lista = (await chamar(listCampaigns, "gerente", { shopId: LOJA })) as Array<{
      name: string;
    }>;
    expect(lista.map((c) => c.name).sort()).toEqual(["Black Friday", "Promo"]);
  });

  it("gerente dispara pela RPC do banco, sem gravar nem enviar direto", async () => {
    const r = await chamar(startCampaign, "gerente", { campaignId: CAMPANHA });
    expect(r).toEqual({ queued: 2, entrouAgora: true });
    expect(estado.disparo).toHaveBeenCalledTimes(1);
    expect(estado.disparo).toHaveBeenCalledWith({ _campaign_id: CAMPANHA });
    // o portão de gestão roda ANTES da RPC
    const nomes = sb.chamadasRpc.map((c) => c.nome);
    expect(nomes.indexOf("is_shop_manager")).toBeLessThan(
      nomes.indexOf("dz23_start_whatsapp_campaign"),
    );
    // nenhuma escrita direta (nem service role): quem grava é a RPC
    expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(sb.tabelas.whatsapp_campaign_recipients).toHaveLength(0);
  });

  it("campanha de outra loja é recusada sem chegar à RPC", async () => {
    await expect(chamar(startCampaign, "gerente", { campaignId: CAMPANHA_OUTRA })).rejects.toThrow(
      "forbidden",
    );
    expect(estado.disparo).not.toHaveBeenCalled();
  });

  it("as recusas da RPC viram frase para a gestão", async () => {
    for (const [codigo, frase] of [
      ["campaign_plan_access_restricted", "plano do estabelecimento não permite"],
      ["campaign_status_not_startable:canceled", "Status atual não permite envio"],
      ["campaign_not_found_or_forbidden", "forbidden"],
      // detalhe interno do banco não vai ao navegador
      ['relation "x" does not exist', "Não foi possível disparar a campanha agora"],
    ] as const) {
      estado.disparo.mockReturnValueOnce({ data: null, error: { message: codigo } });
      await expect(chamar(startCampaign, "gerente", { campaignId: CAMPANHA })).rejects.toThrow(
        frase,
      );
    }
  });

  it("gerente de outra loja não cria campanha nela", async () => {
    await expect(chamar(createCampaign, "gerente", { ...nova, shopId: OUTRA })).rejects.toThrow(
      "forbidden",
    );
  });

  it("falha na consulta do papel = recusa (falha fechada)", async () => {
    sb = makeSupabaseMock(
      { whatsapp_campaigns: [{ id: CAMPANHA, shop_id: LOJA, status: "draft" }] },
      {
        gravar: true,
        rpc: {
          is_shop_manager: () => ({ data: null, error: { message: "fora" } }),
          dz23_start_whatsapp_campaign: (a: unknown) => estado.disparo(a),
        },
      },
    );
    await expect(chamar(createCampaign, "dona", nova)).rejects.toThrow("forbidden");
    await expect(chamar(startCampaign, "dona", { campaignId: CAMPANHA })).rejects.toThrow(
      "forbidden",
    );
    expect(sb.tabelas.whatsapp_campaigns).toHaveLength(1);
    expect(estado.disparo).not.toHaveBeenCalled();
  });
});

describe("contagem de quem vai receber a campanha", () => {
  it.each(["recepcao", "profissional"] as const)("%s é recusado no servidor", async (papel) => {
    await expect(chamar(contarPublicoDaCampanha, papel, { shopId: LOJA })).rejects.toThrow(
      "forbidden",
    );
    expect(sb.chamadasRpc.map((c) => c.nome)).not.toContain("brizu_campanha_publico");
  });

  it.each(["dona", "admin", "gerente"] as const)("%s recebe os dois números", async (papel) => {
    await expect(chamar(contarPublicoDaCampanha, papel, { shopId: LOJA })).resolves.toEqual({
      vaoReceber: 2,
      puladosRecentes: 1,
    });
  });
});
