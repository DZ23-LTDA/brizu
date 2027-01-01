/**
 * R64, A1: a chave da Evolution é uma só para todas as lojas. Um nome de conexão que não seja o da própria loja (o da
 * plataforma, que envia os códigos de login, ou o de outra loja) é tratado como "sem conexão": nenhuma operação chega
 * ao provedor, mesmo que o nome esteja gravado no banco.
 */
import { globSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const DA_LOJA = "dz23_3a674076695b4c1c83509692";
const m = vi.hoisted(() => ({ sb: null as unknown, plataforma: "plataforma-otp" }));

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
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (nome: string) =>
    ({
      OTP_WA_INSTANCE: m.plataforma,
      EVOLUTION_API_URL: "http://evolution.invalid",
      EVOLUTION_API_KEY: "chave-de-teste",
      EVOLUTION_WEBHOOK_BASE_URL: "http://app.invalid",
    })[nome],
}));

const { pareceInstanciaDeLoja } = await import("@/lib/atendimento/nome-de-instancia-de-loja");
const { instanceNameForShop, instanciaDaLoja } =
  await import("@/lib/atendimento/instancia-da-loja.server");
const hub = await import("@/lib/atendimento/whatsapp.server");
const { evolutionLogout, evolutionSyncHistory } =
  await import("@/lib/atendimento/evolution.functions");

const provedor = vi.fn(async () => Response.json({ state: "open" }));
const rpcs = () =>
  (m.sb as ReturnType<typeof makeSupabaseMock>).chamadasRpc.map((c) => c.nome).sort();

function lojaCom(nome: string | null) {
  m.sb = makeSupabaseMock(
    { shops: [{ id: LOJA, whatsapp_instance_name: nome, whatsapp_status: "connected" }] },
    {
      gravar: true,
      rpc: {
        is_shop_primary_owner: () => true,
        capture_evolution_status_probe: () => ({
          captured: true,
          generation: null,
          instance_name: nome,
          status: "connected",
          desired_state: null,
          lease_active: false,
        }),
        claim_evolution_instance_operation: () => ({ claimed: false, reason: "lease_denied" }),
        evolution_compensacoes_pendentes: () => [
          {
            shop_id: LOJA,
            instance_name: nome,
            criada_em: new Date().toISOString(),
            tentativas: 0,
          },
        ],
        evolution_compensacao_iniciar_reconciliacao: () => ({
          iniciada: true,
          generation: 1,
          instance_name: nome,
          expirada: false,
        }),
        release_evolution_instance_operation: () => true,
      },
    },
  );
}

beforeEach(() => {
  m.plataforma = "plataforma-otp";
  provedor.mockClear();
  vi.stubGlobal("fetch", provedor);
});

describe("nome da conexão", () => {
  it("vale o derivado da loja e as variações do banco", () => {
    expect(instanceNameForShop(LOJA)).toBe(DA_LOJA);
    for (const nome of [DA_LOJA, `${DA_LOJA}_r2`, `${DA_LOJA}_r10`, `  ${DA_LOJA} `])
      expect(instanciaDaLoja(LOJA, nome)).toBe(nome.trim());
  });

  it("id em maiúsculas é a mesma loja: o nome gravado em minúsculas continua valendo", () => {
    expect(instanceNameForShop(LOJA.toUpperCase())).toBe(DA_LOJA);
    expect(instanciaDaLoja(LOJA.toUpperCase(), `${DA_LOJA}_r2`)).toBe(`${DA_LOJA}_r2`);
  });

  it.each([
    null,
    "",
    "plataforma-otp",
    "dz23_11111111111141118111111111",
    `${DA_LOJA}_r1`,
    `${DA_LOJA}_r2/../plataforma-otp`,
    `${DA_LOJA}x`,
    DA_LOJA.toUpperCase(),
  ])("recusa %s", (nome) => expect(instanciaDaLoja(LOJA, nome)).toBeNull());

  it("recusa o nome da plataforma até quando ele tem o formato da loja", () => {
    m.plataforma = DA_LOJA;
    expect(instanciaDaLoja(LOJA, DA_LOJA)).toBeNull();
    expect(pareceInstanciaDeLoja(DA_LOJA)).toBe(true);
    expect(pareceInstanciaDeLoja("plataforma-otp")).toBe(false);
  });
});

describe.each(["plataforma-otp", "dz23_11111111111141118111111111"])(
  "loja apontada para %s: nenhum pedido à Evolution",
  (nome) => {
    const pela = (fn: unknown) =>
      (fn as (a: unknown) => Promise<unknown>)({
        data: { shopId: LOJA },
        context: { userId: "dona", supabase: m.sb },
      });
    beforeEach(() => lojaCom(nome));

    it("sincronizar e desconectar pela tela são recusados", async () => {
      await expect(pela(evolutionSyncHistory)).resolves.toMatchObject({ ok: false });
      await expect(pela(evolutionLogout)).resolves.toEqual({ ok: false, error: "no_instance" });
      expect(provedor).not.toHaveBeenCalled();
      expect(rpcs()).toEqual(["is_shop_primary_owner", "is_shop_primary_owner"]);
    });

    it("desconectar, renovar o QR e conferir o webhook param antes do provedor e do lease", async () => {
      await expect(hub.disconnectEvolution(LOJA, "dona")).rejects.toThrow("NO_INSTANCE");
      await expect(hub.refreshEvolutionQr(LOJA, "dona")).rejects.toThrow("NO_INSTANCE");
      await expect(hub.conferirWebhookEvolution(LOJA)).resolves.toEqual({
        ok: false,
        categoria: "sem_instancia",
      });
      expect(provedor).not.toHaveBeenCalled();
      expect(rpcs()).toEqual([]);
    });

    it("apagar e consultar não citam o nome alheio", async () => {
      await expect(hub.deleteEvolutionInstance(LOJA, "dona")).rejects.toThrow();
      await expect(hub.getEvolutionStatus(LOJA)).resolves.toMatchObject({
        state: "NO_INSTANCE",
        instanceName: null,
      });
      expect(provedor).not.toHaveBeenCalled();
      expect(
        JSON.stringify((m.sb as ReturnType<typeof makeSupabaseMock>).chamadasRpc),
      ).not.toContain(nome);
    });

    it("a rotina de compensações solta o lease sem consultar nem apagar", async () => {
      await expect(hub.reconciliarCompensacoesPendentes()).resolves.toMatchObject({
        concluidas: 0,
        ficaram: 1,
      });
      expect(provedor).not.toHaveBeenCalled();
      expect(rpcs()).toEqual([
        "evolution_compensacao_iniciar_reconciliacao",
        "evolution_compensacoes_pendentes",
        "release_evolution_instance_operation",
      ]);
    });

    it("enviar não sai pela conexão alheia", async () => {
      const { sendTextForShop } = await import("@/lib/atendimento/evolution.server");
      const { OPERACIONAL } = await import("@/lib/atendimento/finalidade-do-envio");
      await expect(
        sendTextForShop(LOJA, "5511977770001", "oi", { finalidade: OPERACIONAL }),
      ).resolves.toMatchObject({ sent: false });
      expect(provedor).not.toHaveBeenCalled();
    });
  },
);

it("contraprova: com o nome da própria loja, a consulta chega ao provedor", async () => {
  lojaCom(DA_LOJA);
  await hub.getEvolutionStatus(LOJA);
  expect(provedor).toHaveBeenCalledWith(expect.stringContaining(DA_LOJA), expect.anything());
  provedor.mockClear();
  await hub.reconciliarCompensacoesPendentes();
  expect(provedor).toHaveBeenCalledWith(expect.stringContaining(DA_LOJA), expect.anything());
});

/** Lê o nome gravado sem passar por instanciaDaLoja: `x.whatsapp_instance_name` ou desestruturado. */
const leDireto = (codigo: string) =>
  /[.\]]\s*whatsapp_instance_name\b|\[\s*["'`]whatsapp_instance_name["'`]\s*\]|\{[^{}"'`]*\bwhatsapp_instance_name\b[^{}"'`]*\}\s*=[^=>]/.test(
    codigo
      .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
      .replace(/instanciaDaLoja\([^;]*?whatsapp_instance_name\s*,?\s*\)/g, ""),
  );

it("o servidor só usa o nome gravado por instanciaDaLoja", () => {
  // a prova da prova: as formas de ler direto são reconhecidas, e a certa não
  for (const ruim of [
    "const c = loja.data?.whatsapp_instance_name;",
    'const c = loja["whatsapp_instance_name"];',
    "const { whatsapp_instance_name: c } = loja;",
  ])
    expect(leDireto(ruim), ruim).toBe(true);
  expect(leDireto("instanciaDaLoja(id, loja.data?.whatsapp_instance_name)")).toBe(false);

  const arquivos = globSync("src/{lib,routes/api}/**/*.ts");
  expect(arquivos.length).toBeGreaterThan(300);
  expect(arquivos.filter((a) => leDireto(readFileSync(a, "utf8")))).toEqual([]);
});
