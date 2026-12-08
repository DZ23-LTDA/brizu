import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

const mocks = vi.hoisted(() => {
  const missing = new Error("provider instance missing");
  /** como EvolutionApiError: o provedor RESPONDEU com esse status */
  class EvolutionApiError extends Error {
    constructor(public readonly status: number) {
      super(`Evolution ${status}`);
    }
  }
  return {
    missing,
    EvolutionApiError,
    /** a linha da loja NA TABELA do mock único (as RPCs e os updates mexem nela) */
    shop: {
      id: "shop-1",
      whatsapp_instance_name: "barber-barbaeragoias" as string | null,
      whatsapp_status: "disconnected",
    },
    sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
    /** a operação (lease) de CADA loja, como evolution_instance_operation_leases */
    ops: {} as Record<
      string,
      {
        generation: number;
        desired: "present" | "absent" | "disconnecting";
        token: string | null;
        /** instance_name da operação: o do último claim ou finalize */
        name?: string | null;
      }
    >,
    /** a operação da loja dos casos (shop-1) */
    get operation() {
      return (this.ops["shop-1"] ??= { generation: 0, desired: "present", token: null });
    },
    /** um caso que opera DE PROPÓSITO na outra loja desliga a conferência dela */
    outraLojaTocada: false,
    /** chamadas a evolution_reservar_compensacao e falha simulada dela */
    reservas: [] as Array<Record<string, unknown>>,
    reservaFalha: false,
    audits: [] as Array<Record<string, unknown>>,
    getConnectionState: vi.fn(),
    createInstance: vi.fn(),
    connectInstance: vi.fn(),
    deleteInstance: vi.fn(),
    logoutInstance: vi.fn(),
    setWebhook: vi.fn(),
    buildWebhookUrl: vi.fn((name: string) => `https://barber.example/webhook/${name}`),
    ensureShopWebhookSecret: vi.fn(),
    garantirWebhookDaInstancia: vi.fn(),
    logError: vi.fn(),
    logWarn: vi.fn(),
  };
});

function operationRpc(name: string, args: Record<string, unknown>) {
  // como no banco: sem operação da loja, finalizar e liberar não acham nada
  if (
    ["finalize_evolution_instance_operation", "release_evolution_instance_operation"].includes(
      name,
    ) &&
    !mocks.ops[args._shop_id as string]
  ) {
    const chave = name.startsWith("finalize") ? "completed" : "released";
    return Promise.resolve({
      data: { [chave]: false, desired_state: null, generation: null },
      error: null,
    });
  }
  // a operação e a loja são as do _shop_id pedido
  const op = (mocks.ops[args._shop_id as string] ??= {
    generation: 0,
    desired: "present",
    token: null,
  });
  const shop = mocks.sb!.tabelas.shops!.find((l) => l.id === args._shop_id) as
    | { whatsapp_instance_name: string | null; whatsapp_status: string }
    | undefined;
  if (!shop) return Promise.resolve({ data: null, error: { code: "P0002", message: "shop" } });
  if (name === "capture_evolution_status_probe") {
    return Promise.resolve({
      data: {
        captured: true,
        generation: op.generation,
        instance_name: shop.whatsapp_instance_name,
        status: shop.whatsapp_status,
        desired_state: op.desired,
        lease_active: op.token !== null,
      },
      error: null,
    });
  }
  if (name === "apply_evolution_status_probe") {
    const sameGeneration = op.generation === args._generation;
    const sameBinding = shop.whatsapp_instance_name === args._instance_name;
    const applied = sameGeneration && sameBinding && op.desired === "present" && !op.token;
    if (applied) shop.whatsapp_status = args._status as string;
    return Promise.resolve({
      data: {
        applied,
        reason: !sameGeneration
          ? "generation_changed"
          : !sameBinding
            ? "binding_changed"
            : op.token
              ? "lease_active"
              : op.desired !== "present"
                ? "desired_state_changed"
                : undefined,
        generation: op.generation,
        instance_name: shop.whatsapp_instance_name,
        status: shop.whatsapp_status,
      },
      error: null,
    });
  }
  // como evolution_reservar_compensacao (20261124002060, provada em
  // tests/sql/evolution-compensacao-reserva.sql): só com o lease da própria
  // tentativa, ou depois de um DELETE concluído sem nova geração, e sempre para
  // o MESMO nome registrado na operação
  if (name === "evolution_reservar_compensacao") {
    mocks.reservas.push({ ...args });
    if (mocks.reservaFalha) return Promise.resolve({ data: null, error: { message: "boom" } });
    const mesmoNome = (op.name ?? null) === args._instance_name;
    if (op.token === args._token && op.generation === args._generation && mesmoNome) {
      return Promise.resolve({
        data: { pode_apagar: true, generation: op.generation, caso: "lease_proprio" },
        error: null,
      });
    }
    if (op.desired === "absent" && !op.token && !shop.whatsapp_instance_name && mesmoNome) {
      op.generation += 1;
      op.token = args._token as string;
      return Promise.resolve({
        data: { pode_apagar: true, generation: op.generation, caso: "apos_delete" },
        error: null,
      });
    }
    return Promise.resolve({
      data: {
        pode_apagar: false,
        motivo:
          op.token === args._token && op.generation === args._generation
            ? "nome_diferente"
            : op.token
              ? "outra_operacao_em_curso"
              : op.desired === "present"
                ? "nova_geracao_present"
                : shop.whatsapp_instance_name
                  ? "vinculo_presente"
                  : "nome_diferente",
      },
      error: null,
    });
  }
  const intent = args._intent as "present" | "absent" | "disconnecting" | undefined;
  if (name === "claim_evolution_instance_operation") {
    if (
      intent === "present" &&
      (op.token || (op.desired === "absent" && shop.whatsapp_instance_name))
    ) {
      return Promise.resolve({
        data: {
          claimed: false,
          generation: op.generation,
          desired_state: op.desired,
          reason: op.token
            ? op.desired === "disconnecting"
              ? "disconnect_in_progress"
              : "delete_in_progress"
            : "delete_pending",
        },
        error: null,
      });
    }
    if (intent === "absent" && ["absent", "disconnecting"].includes(op.desired) && op.token) {
      return Promise.resolve({
        data: {
          claimed: false,
          generation: op.generation,
          desired_state: op.desired,
          reason: op.desired === "disconnecting" ? "disconnect_in_progress" : "delete_in_progress",
        },
        error: null,
      });
    }
    if (intent === "disconnecting" && op.token) {
      return Promise.resolve({
        data: {
          claimed: false,
          generation: op.generation,
          desired_state: op.desired,
          reason: "operation_in_progress",
        },
        error: null,
      });
    }
    op.generation += 1;
    op.desired = intent!;
    op.token = args._token as string;
    op.name = (args._instance_name as string | null) ?? null;
    return Promise.resolve({
      data: {
        claimed: true,
        generation: op.generation,
        desired_state: op.desired,
      },
      error: null,
    });
  }
  if (name === "finalize_evolution_instance_operation") {
    const completed =
      op.token === args._token && op.generation === args._generation && op.desired === intent;
    if (completed && intent === "present" && !String(args._instance_name ?? "").trim())
      return Promise.resolve({
        data: null,
        error: { code: "22023", message: "instance_name_required" },
      });
    // disconnecting só vale para o MESMO vínculo (UPDATE ... AND whatsapp_instance_name)
    if (
      completed &&
      intent === "disconnecting" &&
      shop.whatsapp_instance_name !== args._instance_name
    )
      return Promise.resolve({
        data: null,
        error: { code: "40001", message: "instance_binding_changed" },
      });
    if (completed) {
      if (intent === "present") {
        shop.whatsapp_instance_name = args._instance_name as string;
        shop.whatsapp_status = "connecting";
      } else if (intent === "absent") {
        shop.whatsapp_instance_name = null;
        shop.whatsapp_status = "disconnected";
      } else {
        shop.whatsapp_status = "disconnected";
        op.desired = "present";
      }
      op.token = null;
      op.name = (args._instance_name as string | null) ?? null;
    }
    return Promise.resolve({
      data: {
        completed,
        generation: op.generation,
        desired_state: op.desired,
      },
      error: null,
    });
  }
  if (name === "release_evolution_instance_operation") {
    const released = op.token === args._token && op.generation === args._generation;
    if (released) {
      // como release_evolution_instance_operation: "disconnecting" volta a
      // "present" se a loja ainda tem instância, senão vira "absent"
      if (op.desired === "disconnecting")
        op.desired = shop.whatsapp_instance_name ? "present" : "absent";
      op.token = null;
    }
    return Promise.resolve({
      data: {
        released,
        generation: op.generation,
        desired_state: op.desired,
      },
      error: null,
    });
  }
  throw new Error(`unexpected rpc ${name}`);
}

/*
 * Mock único do Supabase em modo estrito (correção 11): shops e
 * whatsapp_audit_logs são tabelas de verdade. Há OUTRA loja (com a sua própria
 * instância): nada da operação pode alcançá-la. As funções da operação
 * (claim/finalize/release e o probe de status) respondem como as migrações,
 * gravando na linha da loja (provadas no banco em
 * tests/sql/evolution-operation-assertions.sql e
 * tests/sql/evolution-release-comportamento.sql).
 */
const OUTRA_LOJA = {
  id: "shop-2",
  // nome PRÓPRIO: assim cada chamada ao provedor mostra de qual loja ela é
  whatsapp_instance_name: "barber-outra-loja",
  whatsapp_status: "connected",
};
const RPCS = [
  "capture_evolution_status_probe",
  "apply_evolution_status_probe",
  "claim_evolution_instance_operation",
  "finalize_evolution_instance_operation",
  "release_evolution_instance_operation",
  "evolution_reservar_compensacao",
];
function montar() {
  mocks.sb = makeSupabaseMock(
    { shops: [mocks.shop, { ...OUTRA_LOJA }], whatsapp_audit_logs: mocks.audits },
    {
      gravar: true,
      // como o índice único parcial shops_whatsapp_instance_name_key
      unicas: { shops: [["id"], ["whatsapp_instance_name"]] },
      rpc: Object.fromEntries(
        RPCS.map((nome) => [
          nome,
          (args: unknown) => operationRpc(nome, args as Record<string, unknown>),
        ]),
      ),
    },
  );
}
const outraLoja = () => mocks.sb!.tabelas.shops!.find((l) => l.id === "shop-2");

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return mocks.sb;
  },
}));

vi.mock("@/lib/evolution.server", () => ({
  getConnectionState: mocks.getConnectionState,
  createInstance: mocks.createInstance,
  connectInstance: mocks.connectInstance,
  deleteInstance: mocks.deleteInstance,
  logoutInstance: mocks.logoutInstance,
  setWebhook: mocks.setWebhook,
  buildWebhookUrl: mocks.buildWebhookUrl,
  isEvolutionInstanceMissing: (error: unknown) => error === mocks.missing,
  EvolutionApiError: mocks.EvolutionApiError,
}));

vi.mock("@/lib/evolution.functions", () => ({
  ensureShopWebhookSecret: mocks.ensureShopWebhookSecret,
  garantirWebhookDaInstancia: mocks.garantirWebhookDaInstancia,
}));

vi.mock("@/lib/logger", () => ({
  // o logger inteiro: getEvolutionStatus usa debug quando o fence descarta um
  // probe antigo (sem ele o status virava ERROR em vez de DISCONNECTED)
  logger: { error: mocks.logError, warn: mocks.logWarn, info: vi.fn(), debug: vi.fn() },
}));

import {
  AVISO_WEBHOOK_NAO_REGRAVADO,
  categoriaFalhaWebhook,
  conferirWebhookEvolution,
  createEvolutionInstance,
  deleteEvolutionInstance,
  disconnectEvolution,
  getEvolutionStatus,
  refreshEvolutionQr,
} from "@/lib/quest/whatsapp.server";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Evolution instance self-heal", () => {
  afterEach(() => {
    // em todo caso: a OUTRA loja (mesmo nome de instância) fica intacta e toda
    // auditoria é desta loja
    if (!mocks.outraLojaTocada) {
      expect(outraLoja()).toEqual(OUTRA_LOJA);
      expect(mocks.ops["shop-2"]).toBeUndefined();
    }
    if (!mocks.outraLojaTocada) for (const a of mocks.audits) expect(a.shop_id).toBe("shop-1");
  });

  beforeEach(() => {
    mocks.shop.whatsapp_instance_name = "barber-barbaeragoias";
    mocks.shop.whatsapp_status = "disconnected";
    for (const k of Object.keys(mocks.ops)) delete mocks.ops[k];
    mocks.outraLojaTocada = false;
    Object.assign(mocks.shop, {
      whatsapp_instance_name: "barber-barbaeragoias",
      whatsapp_status: "disconnected",
    });
    mocks.audits.length = 0;
    mocks.reservas.length = 0;
    mocks.reservaFalha = false;
    vi.clearAllMocks();
    montar();
    mocks.ensureShopWebhookSecret.mockResolvedValue("shop-webhook-secret");
    mocks.setWebhook.mockResolvedValue({});
    mocks.deleteInstance.mockResolvedValue({});
    mocks.logoutInstance.mockResolvedValue({});
    mocks.garantirWebhookDaInstancia.mockResolvedValue("ok");
  });

  it("recria uma referência persistida ausente com o mesmo nome legado", async () => {
    mocks.getConnectionState
      .mockRejectedValueOnce(mocks.missing)
      .mockResolvedValueOnce({ state: "connecting" });
    mocks.createInstance.mockResolvedValue({ qrcode: { base64: "qr-data" } });

    const result = await createEvolutionInstance("shop-1", "owner-1");

    expect(mocks.createInstance).toHaveBeenCalledWith("barber-barbaeragoias");
    expect(mocks.shop).toMatchObject({
      whatsapp_instance_name: "barber-barbaeragoias",
      whatsapp_status: "connecting",
    });
    expect(mocks.setWebhook).toHaveBeenCalledWith(
      "barber-barbaeragoias",
      "https://barber.example/webhook/barber-barbaeragoias",
      { Authorization: "Bearer shop-webhook-secret" },
    );
    expect(mocks.audits).toContainEqual(
      expect.objectContaining({
        action: "instance_recreated",
        shop_id: "shop-1",
        user_id: "owner-1",
      }),
    );
    expect(result).toMatchObject({
      instanceName: "barber-barbaeragoias",
      state: "QR_PENDING",
      qrCode: "qr-data",
    });
  });

  it("não cria outra instância quando a referência persistida está viva", async () => {
    mocks.getConnectionState.mockResolvedValue({ state: "open" });

    const result = await createEvolutionInstance("shop-1", "owner-1");

    expect(result.state).toBe("CONNECTED");
    expect(mocks.createInstance).not.toHaveBeenCalled();
    expect(mocks.setWebhook).not.toHaveBeenCalled();
    expect(mocks.audits).toHaveLength(0);
    // fora do lease nada escreve no provedor (o webhook é do Status/reconectar)
    expect(mocks.garantirWebhookDaInstancia).not.toHaveBeenCalled();
  });

  it("reconectar uma instância já conectada regrava o webhook SOB o lease, sem QR", async () => {
    mocks.connectInstance.mockResolvedValueOnce({ instance: "barber-barbaeragoias" });
    mocks.getConnectionState.mockResolvedValue({ state: "open" });
    let leaseNaRegravacao: string | null = "nao-chamado";
    mocks.garantirWebhookDaInstancia.mockImplementationOnce(async () => {
      leaseNaRegravacao = mocks.operation.token;
      return "regravado";
    });

    const result = await refreshEvolutionQr("shop-1", "owner-1");

    expect(mocks.garantirWebhookDaInstancia).toHaveBeenCalledWith(
      "barber-barbaeragoias",
      "shop-1",
      { forcar: true },
    );
    // regravou com o lease ainda tomado; depois a operação foi finalizada
    expect(leaseNaRegravacao).toEqual(expect.any(String));
    expect(mocks.operation.token).toBeNull();
    expect(mocks.createInstance).not.toHaveBeenCalled();
    expect(result).toMatchObject({ state: "CONNECTED", qrCode: null });
    expect(result.webhookAviso).toBeUndefined();
  });

  it("reconectar com webhook que falha: a conexão segue, a tela recebe o aviso e o log só a categoria", async () => {
    mocks.connectInstance.mockResolvedValueOnce({ instance: "barber-barbaeragoias" });
    mocks.getConnectionState.mockResolvedValue({ state: "open" });
    mocks.garantirWebhookDaInstancia.mockRejectedValueOnce(
      Object.assign(new Error("Evolution /webhook/set 500: Bearer shop-webhook-secret"), {
        status: 500,
      }),
    );

    const result = await refreshEvolutionQr("shop-1", "owner-1");

    expect(result.state).toBe("CONNECTED");
    expect(result.webhookAviso).toBe(AVISO_WEBHOOK_NAO_REGRAVADO);
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain("shop-webhook-secret");
    expect(mocks.logError).toHaveBeenCalledWith(
      "[quest.whatsapp] webhook_regravacao_falhou",
      undefined,
      expect.objectContaining({ categoria: "provedor_500" }),
    );
  });

  describe("botão Status: conferirWebhookEvolution", () => {
    it("regrava sob o lease e libera sem mudar o estado da conexão", async () => {
      mocks.shop.whatsapp_status = "connected";
      let leaseNaRegravacao: string | null = null;
      mocks.garantirWebhookDaInstancia.mockImplementationOnce(async () => {
        leaseNaRegravacao = mocks.operation.token;
        return "regravado";
      });

      await expect(conferirWebhookEvolution("shop-1")).resolves.toEqual({
        ok: true,
        situacao: "regravado",
      });

      expect(leaseNaRegravacao).toEqual(expect.any(String));
      expect(mocks.operation.token).toBeNull();
      expect(mocks.shop).toMatchObject({
        whatsapp_instance_name: "barber-barbaeragoias",
        whatsapp_status: "connected",
      });
      expect(mocks.connectInstance).not.toHaveBeenCalled();
      expect(mocks.logoutInstance).not.toHaveBeenCalled();
      expect(mocks.deleteInstance).not.toHaveBeenCalled();
    });

    it("DELETE em curso: recusa sem tocar no provedor", async () => {
      // o DELETE tomou o lease (intenção absent) e ainda não terminou
      Object.assign(mocks.operation, {
        generation: 7,
        desired: "absent",
        token: "lease-do-delete",
      });

      await expect(conferirWebhookEvolution("shop-1")).resolves.toEqual({
        ok: false,
        categoria: "operacao_em_andamento",
      });
      expect(mocks.garantirWebhookDaInstancia).not.toHaveBeenCalled();
      // o lease do DELETE continua dele
      expect(mocks.operation).toMatchObject({ token: "lease-do-delete", desired: "absent" });
    });

    it("logout em curso: recusa sem tocar no provedor", async () => {
      Object.assign(mocks.operation, { desired: "disconnecting", token: "lease-do-logout" });
      await expect(conferirWebhookEvolution("shop-1")).resolves.toMatchObject({ ok: false });
      expect(mocks.garantirWebhookDaInstancia).not.toHaveBeenCalled();
    });

    it("vínculo trocado depois do lease: nada escrito no provedor", async () => {
      // o vínculo some entre a primeira leitura e a releitura sob o lease
      const claim = mocks.sb!.rpc;
      mocks.sb!.rpc = ((nome: string, args: unknown) => {
        const r = claim(nome as never, args as never);
        if (nome === "claim_evolution_instance_operation") mocks.shop.whatsapp_instance_name = null;
        return r;
      }) as typeof claim;

      await expect(conferirWebhookEvolution("shop-1")).resolves.toEqual({
        ok: false,
        categoria: "vinculo_mudou",
      });
      expect(mocks.garantirWebhookDaInstancia).not.toHaveBeenCalled();
      expect(mocks.operation.token).toBeNull();
    });

    it("loja sem instância: nada a fazer", async () => {
      mocks.shop.whatsapp_instance_name = null;
      await expect(conferirWebhookEvolution("shop-1")).resolves.toEqual({
        ok: false,
        categoria: "sem_instancia",
      });
      expect(mocks.ops["shop-1"]).toBeUndefined();
    });
  });

  it.each([
    [new Error("EVOLUTION_WEBHOOK_BASE_URL inválida: ..."), "base_invalida"],
    [new Error("EVOLUTION_OPERATION_IN_PROGRESS:delete_in_progress"), "operacao_em_andamento"],
    [new Error("EVOLUTION_OPERATION_SUPERSEDED"), "vinculo_mudou"],
    [
      new Error("evolution_webhook_secret_persist_failed"),
      "evolution_webhook_secret_persist_failed",
    ],
    [Object.assign(new Error("Evolution 401: Bearer abc"), { status: 401 }), "provedor_401"],
    [new Error("qualquer coisa com Bearer abc"), "falha_desconhecida"],
  ])("categoriaFalhaWebhook nunca devolve o texto bruto (%s)", (erro, categoria) => {
    expect(categoriaFalhaWebhook(erro)).toBe(categoria);
  });

  it("não recria a referência quando o provider está apenas indisponível", async () => {
    const outage = new Error("provider unavailable");
    mocks.getConnectionState.mockRejectedValueOnce(outage);

    await expect(createEvolutionInstance("shop-1", "owner-1")).rejects.toBe(outage);

    expect(mocks.createInstance).not.toHaveBeenCalled();
    expect(mocks.audits).toHaveLength(0);
  });

  it("mantém o GET de status controlado quando a referência persistida retorna 404", async () => {
    mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);

    const result = await getEvolutionStatus("shop-1");

    expect(result).toMatchObject({
      instanceName: "barber-barbaeragoias",
      state: "DISCONNECTED",
      errorMessage: "instance_not_found",
    });
    expect(mocks.createInstance).not.toHaveBeenCalled();
  });

  it("descarta probe open antigo quando logout vence durante a consulta", async () => {
    const providerProbe = deferred<{ state: string }>();
    mocks.shop.whatsapp_status = "connected";
    mocks.getConnectionState.mockReturnValueOnce(providerProbe.promise);

    const probe = getEvolutionStatus("shop-1");
    await vi.waitFor(() => expect(mocks.getConnectionState).toHaveBeenCalledTimes(1));

    await expect(disconnectEvolution("shop-1", "owner-logout")).resolves.toMatchObject({
      state: "DISCONNECTED",
    });
    providerProbe.resolve({ state: "open" });

    await expect(probe).resolves.toMatchObject({ state: "DISCONNECTED" });
    expect(mocks.shop.whatsapp_status).toBe("disconnected");
  });

  it("autocorrige o refresh de QR quando a instância persistida virou 404", async () => {
    mocks.connectInstance.mockRejectedValueOnce(mocks.missing);
    mocks.createInstance.mockResolvedValue({ base64: "fresh-qr" });
    mocks.getConnectionState.mockResolvedValueOnce({ state: "connecting" });

    const result = await refreshEvolutionQr("shop-1", "owner-1");

    expect(mocks.createInstance).toHaveBeenCalledWith("barber-barbaeragoias");
    expect(result).toMatchObject({ state: "QR_PENDING", qrCode: "fresh-qr" });
    expect(mocks.audits).toContainEqual(
      expect.objectContaining({ action: "instance_recreated", user_id: "owner-1" }),
    );
  });

  it("compensa a instância e não audita sucesso quando setWebhook falha", async () => {
    mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
    mocks.createInstance.mockResolvedValue({ base64: "qr" });
    mocks.setWebhook.mockRejectedValueOnce(new Error("webhook unavailable"));

    await expect(createEvolutionInstance("shop-1", "owner-1")).rejects.toThrow(
      "webhook unavailable",
    );

    expect(mocks.deleteInstance).toHaveBeenCalledWith("barber-barbaeragoias");
    expect(mocks.shop.whatsapp_instance_name).toBe("barber-barbaeragoias");
    expect(mocks.audits).not.toContainEqual(
      expect.objectContaining({ action: "instance_recreated" }),
    );
  });

  it("compensação que também falha não esconde o motivo original; a órfã vai para o log", async () => {
    mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
    mocks.createInstance.mockResolvedValue({ base64: "qr" });
    mocks.setWebhook.mockRejectedValueOnce(new Error("webhook unavailable"));
    mocks.deleteInstance.mockRejectedValueOnce(new Error("provider delete timeout"));

    // quem conecta vê o motivo da criação; a falha da limpeza fica no log, com
    // a loja e o nome da instância possivelmente órfã
    await expect(createEvolutionInstance("shop-1", "owner-1")).rejects.toThrow(
      "webhook unavailable",
    );
    expect(mocks.logError).toHaveBeenCalledWith(
      expect.stringContaining("evolution_instance_compensation_failed"),
      // só a categoria, nunca o erro bruto do provedor (pode ecoar a chave)
      undefined,
      expect.objectContaining({
        shopId: "shop-1",
        instanceName: "barber-barbaeragoias",
        categoria: "falha_desconhecida",
      }),
    );
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain("provider delete timeout");
    expect(mocks.deleteInstance).toHaveBeenCalledWith("barber-barbaeragoias");
    expect(mocks.audits).not.toContainEqual(
      expect.objectContaining({ action: "instance_recreated" }),
    );
  });

  describe("delete sem resultado confirmado: o lease só cai com a confirmação no provedor", () => {
    const tentativaQueFalha = () => {
      mocks.createInstance.mockResolvedValue({ base64: "qr" });
      mocks.setWebhook.mockRejectedValueOnce(new Error("webhook unavailable"));
      return expect(createEvolutionInstance("shop-1", "owner-1")).rejects.toThrow(
        "webhook unavailable",
      );
    };

    it("tempo-limite e depois a instância ausente (404): o delete foi aplicado, libera", async () => {
      // 1ª consulta: a da criação; 2ª: a confirmação, sob o lease renovado
      mocks.getConnectionState
        .mockRejectedValueOnce(mocks.missing)
        .mockRejectedValueOnce(mocks.missing);
      mocks.deleteInstance.mockRejectedValueOnce(new Error("provider delete timeout"));

      await tentativaQueFalha();
      expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
      // a reserva inicial e a renovação, ambas com o teto de 60 s
      expect(mocks.reservas).toHaveLength(2);
      for (const r of mocks.reservas) expect(r._lease_seconds).toBe(60);
      expect(mocks.ops["shop-1"]!.token).toBeNull();
    });

    it("tempo-limite e a instância ainda viva: repete o delete sob o lease e libera", async () => {
      mocks.getConnectionState
        .mockRejectedValueOnce(mocks.missing)
        .mockResolvedValueOnce({ state: "close" });
      mocks.deleteInstance.mockRejectedValueOnce(new Error("provider delete timeout"));

      await tentativaQueFalha();
      expect(mocks.deleteInstance).toHaveBeenCalledTimes(2);
      expect(mocks.ops["shop-1"]!.token).toBeNull();
    });

    it.each([400, 401, 403, 408, 409, 422, 429, 502])(
      "provedor sem resposta conclusiva (%s) em todas as tentativas: lease mantido, nenhuma geração nova entra",
      async (status) => {
        mocks.getConnectionState
          .mockRejectedValueOnce(mocks.missing)
          .mockResolvedValueOnce({ state: "close" })
          .mockResolvedValueOnce({ state: "close" });
        mocks.deleteInstance.mockRejectedValue(new mocks.EvolutionApiError(status));

        await tentativaQueFalha();
        // o delete inicial e o de cada uma das 2 confirmações
        expect(mocks.deleteInstance).toHaveBeenCalledTimes(3);
        expect(mocks.ops["shop-1"]!.token).toEqual(expect.any(String));
        expect(mocks.logError).toHaveBeenCalledWith(
          expect.stringContaining("sem resultado confirmado"),
          undefined,
          expect.objectContaining({ shopId: "shop-1", instanceName: "barber-barbaeragoias" }),
        );
        await expect(refreshEvolutionQr("shop-1", "owner-b")).rejects.toThrow(
          "EVOLUTION_OPERATION_IN_PROGRESS",
        );
        expect(mocks.connectInstance).not.toHaveBeenCalled();
      },
    );

    it("lease perdido durante a confirmação: para sem apagar de novo e sem soltar o lease alheio", async () => {
      mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
      mocks.deleteInstance.mockImplementationOnce(async () => {
        // o lease venceu e outra operação o tomou enquanto o delete corria
        Object.assign(mocks.operation, {
          generation: mocks.operation.generation + 1,
          token: "lease-de-outra-operacao",
        });
        throw new Error("provider delete timeout");
      });

      await tentativaQueFalha();
      expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
      expect(mocks.getConnectionState).toHaveBeenCalledTimes(1);
      expect(mocks.operation.token).toBe("lease-de-outra-operacao");
      // o log não promete um lease "mantido" que já é de outra operação
      expect(mocks.logError).toHaveBeenCalledWith(
        expect.stringContaining("lease tomado por outra operação"),
        undefined,
        expect.objectContaining({
          instanceName: "barber-barbaeragoias",
          resultado: "lease_perdido",
        }),
      );
    });

    it("lease perdido ENTRE a consulta e o novo delete: o delete não é repetido", async () => {
      mocks.getConnectionState
        .mockRejectedValueOnce(mocks.missing)
        .mockImplementationOnce(async () => {
          // a consulta demorou: o lease venceu e uma geração nova o tomou
          Object.assign(mocks.operation, {
            generation: mocks.operation.generation + 1,
            desired: "present",
            token: "lease-da-geracao-nova",
          });
          return { state: "close" };
        });
      mocks.deleteInstance.mockRejectedValueOnce(new Error("provider delete timeout"));

      await tentativaQueFalha();
      expect(mocks.getConnectionState).toHaveBeenCalledTimes(2);
      // só o delete inicial; o da instância (agora da geração nova) não sai
      expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
      expect(mocks.operation.token).toBe("lease-da-geracao-nova");
      expect(mocks.logError).toHaveBeenCalledWith(
        expect.stringContaining("lease tomado por outra operação"),
        undefined,
        expect.objectContaining({ resultado: "lease_perdido" }),
      );
    });
  });

  it("delete recusado (4xx) não prova a remoção: só libera depois de confirmar a ausência", async () => {
    mocks.getConnectionState
      .mockRejectedValueOnce(mocks.missing)
      // a confirmação sob o lease: a instância já não existe
      .mockRejectedValueOnce(mocks.missing);
    mocks.createInstance.mockResolvedValue({ base64: "qr" });
    mocks.setWebhook.mockRejectedValueOnce(new Error("webhook unavailable"));
    mocks.deleteInstance.mockRejectedValueOnce(new mocks.EvolutionApiError(401));

    await expect(createEvolutionInstance("shop-1", "owner-1")).rejects.toThrow(
      "webhook unavailable",
    );
    expect(mocks.logError).toHaveBeenCalledWith(
      expect.stringContaining("evolution_instance_compensation_failed"),
      undefined,
      expect.objectContaining({ shopId: "shop-1" }),
    );
    expect(mocks.getConnectionState).toHaveBeenCalledTimes(2);
    expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
    expect(mocks.ops["shop-1"]!.token).toBeNull();
  });

  it("DELETE vence self-heal já em voo e a instância criada é compensada", async () => {
    const webhook = deferred<Record<string, never>>();
    mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
    mocks.createInstance.mockResolvedValue({ base64: "qr" });
    mocks.setWebhook.mockReturnValueOnce(webhook.promise);

    const selfHeal = createEvolutionInstance("shop-1", "owner-heal");
    await vi.waitFor(() => expect(mocks.setWebhook).toHaveBeenCalledTimes(1));

    await expect(deleteEvolutionInstance("shop-1", "owner-delete")).resolves.toEqual({
      state: "NO_INSTANCE",
    });
    webhook.resolve({});

    await expect(selfHeal).rejects.toThrow("EVOLUTION_OPERATION_SUPERSEDED");
    expect(mocks.shop.whatsapp_instance_name).toBeNull();
    expect(mocks.deleteInstance).toHaveBeenCalledTimes(2);
    expect(mocks.audits).not.toContainEqual(
      expect.objectContaining({ action: "instance_recreated" }),
    );
    expect(mocks.audits).toContainEqual(
      expect.objectContaining({ action: "instance_deleted", user_id: "owner-delete" }),
    );
  });

  it("não apaga a instância de uma nova geração present após DELETE", async () => {
    const firstWebhook = deferred<Record<string, never>>();
    mocks.getConnectionState
      .mockRejectedValueOnce(mocks.missing)
      .mockResolvedValueOnce({ state: "connecting" });
    mocks.createInstance.mockResolvedValue({ base64: "qr" });
    mocks.setWebhook.mockReturnValueOnce(firstWebhook.promise).mockResolvedValueOnce({});

    const generationA = createEvolutionInstance("shop-1", "owner-a");
    await vi.waitFor(() => expect(mocks.setWebhook).toHaveBeenCalledTimes(1));

    await expect(deleteEvolutionInstance("shop-1", "owner-delete")).resolves.toEqual({
      state: "NO_INSTANCE",
    });

    const generationC = await createEvolutionInstance("shop-1", "owner-c");
    expect(generationC).toMatchObject({
      instanceName: "dz23_shop1",
      state: "QR_PENDING",
    });

    firstWebhook.resolve({});
    await expect(generationA).rejects.toThrow("EVOLUTION_OPERATION_SUPERSEDED");

    expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
    expect(mocks.shop).toMatchObject({
      whatsapp_instance_name: "dz23_shop1",
      whatsapp_status: "connecting",
    });
    expect(mocks.audits).toContainEqual(
      expect.objectContaining({ action: "instance_created", user_id: "owner-c" }),
    );
    expect(mocks.audits).not.toContainEqual(
      expect.objectContaining({ action: "instance_recreated", user_id: "owner-a" }),
    );
  });

  describe("compensação com o lease garantido (20261124002060)", () => {
    it("reserva ANTES de apagar e libera DEPOIS: durante o delete, nenhuma geração nova entra", async () => {
      const providerDelete = deferred<Record<string, never>>();
      mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
      mocks.createInstance.mockResolvedValue({ base64: "qr" });
      mocks.setWebhook.mockRejectedValueOnce(new Error("webhook unavailable"));
      mocks.deleteInstance.mockReturnValueOnce(providerDelete.promise);

      const falha = createEvolutionInstance("shop-1", "owner-a");
      await vi.waitFor(() => expect(mocks.deleteInstance).toHaveBeenCalledTimes(1));

      // o lease da tentativa continua tomado enquanto o delete corre
      expect(mocks.reservas).toHaveLength(1);
      expect(mocks.operation.token).toEqual(expect.any(String));
      // uma geração nova (reconectar) é recusada nessa janela
      await expect(refreshEvolutionQr("shop-1", "owner-b")).rejects.toThrow(
        "EVOLUTION_OPERATION_IN_PROGRESS",
      );
      expect(mocks.connectInstance).not.toHaveBeenCalled();

      providerDelete.resolve({});
      await expect(falha).rejects.toThrow("webhook unavailable");
      // só agora o lease é liberado
      expect(mocks.operation.token).toBeNull();
      expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
    });

    it("geração nova tomou a loja antes da compensação: a reserva nega e nada é apagado", async () => {
      const webhook = deferred<Record<string, never>>();
      mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
      mocks.createInstance.mockResolvedValue({ base64: "qr" });
      mocks.setWebhook.mockReturnValueOnce(webhook.promise);

      const antiga = createEvolutionInstance("shop-1", "owner-a");
      await vi.waitFor(() => expect(mocks.setWebhook).toHaveBeenCalledTimes(1));
      // o lease da tentativa antiga venceu e uma geração "present" nova o tomou
      Object.assign(mocks.operation, {
        generation: mocks.operation.generation + 1,
        desired: "present",
        token: "lease-da-geracao-nova",
      });
      webhook.reject(new Error("webhook unavailable"));

      await expect(antiga).rejects.toThrow("webhook unavailable");
      expect(mocks.reservas).toHaveLength(1);
      expect(mocks.deleteInstance).not.toHaveBeenCalled();
      // o lease da geração nova continua dela
      expect(mocks.operation.token).toBe("lease-da-geracao-nova");
      expect(mocks.logWarn).toHaveBeenCalledWith(
        expect.stringContaining("compensação não autorizada"),
        expect.objectContaining({ shopId: "shop-1", motivo: "outra_operacao_em_curso" }),
      );
    });

    it("reserva indisponível (erro do banco): nada é apagado e o lease da tentativa é liberado", async () => {
      mocks.reservaFalha = true;
      mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
      mocks.createInstance.mockResolvedValue({ base64: "qr" });
      mocks.setWebhook.mockRejectedValueOnce(new Error("webhook unavailable"));

      await expect(createEvolutionInstance("shop-1", "owner-a")).rejects.toThrow(
        "webhook unavailable",
      );
      expect(mocks.deleteInstance).not.toHaveBeenCalled();
      expect(mocks.operation.token).toBeNull();
      expect(mocks.logWarn).toHaveBeenCalledWith(
        expect.stringContaining("compensação não autorizada"),
        expect.objectContaining({ motivo: "reserva_indisponivel" }),
      );
    });

    it("DELETE concluído antes da compensação: ela toma um lease absent próprio, apaga e libera", async () => {
      const webhook = deferred<Record<string, never>>();
      mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
      mocks.createInstance.mockResolvedValue({ base64: "qr" });
      mocks.setWebhook.mockReturnValueOnce(webhook.promise);

      const tentativa = createEvolutionInstance("shop-1", "owner-a");
      await vi.waitFor(() => expect(mocks.setWebhook).toHaveBeenCalledTimes(1));
      await expect(deleteEvolutionInstance("shop-1", "owner-delete")).resolves.toEqual({
        state: "NO_INSTANCE",
      });
      const geracaoDoDelete = mocks.operation.generation;
      webhook.resolve({});

      await expect(tentativa).rejects.toThrow("EVOLUTION_OPERATION_SUPERSEDED");
      expect(mocks.reservas).toHaveLength(1);
      // apagou a instância criada pela tentativa (a órfã) sob um lease novo
      expect(mocks.deleteInstance).toHaveBeenCalledTimes(2);
      expect(mocks.operation).toMatchObject({
        generation: geracaoDoDelete + 1,
        desired: "absent",
        token: null,
      });
    });

    it("DELETE concluído de OUTRO nome: a reserva nega e a instância da tentativa não é apagada", async () => {
      const webhook = deferred<Record<string, never>>();
      mocks.getConnectionState.mockRejectedValueOnce(mocks.missing);
      mocks.createInstance.mockResolvedValue({ base64: "qr" });
      mocks.setWebhook.mockReturnValueOnce(webhook.promise);

      const tentativa = createEvolutionInstance("shop-1", "owner-a");
      await vi.waitFor(() => expect(mocks.setWebhook).toHaveBeenCalledTimes(1));
      await expect(deleteEvolutionInstance("shop-1", "owner-delete")).resolves.toEqual({
        state: "NO_INSTANCE",
      });
      // o DELETE concluído registrou outro nome (de outra geração)
      mocks.operation.name = "dz23_outra_geracao";
      const antes = { ...mocks.operation };
      webhook.resolve({});

      await expect(tentativa).rejects.toThrow("EVOLUTION_OPERATION_SUPERSEDED");
      expect(mocks.reservas).toHaveLength(1);
      // só o delete do próprio DELETE; a compensação não apagou nada
      expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
      expect(mocks.operation).toEqual(antes);
      expect(mocks.logWarn).toHaveBeenCalledWith(
        expect.stringContaining("compensação não autorizada"),
        expect.objectContaining({ shopId: "shop-1", motivo: "nome_diferente" }),
      );
    });
  });

  it("self-heal iniciado durante DELETE é recusado e não recria a instância", async () => {
    const providerDelete = deferred<Record<string, never>>();
    mocks.deleteInstance.mockReturnValueOnce(providerDelete.promise);

    const deletion = deleteEvolutionInstance("shop-1", "owner-delete");
    await vi.waitFor(() => expect(mocks.deleteInstance).toHaveBeenCalledTimes(1));

    await expect(refreshEvolutionQr("shop-1", "owner-heal")).rejects.toThrow(
      "EVOLUTION_OPERATION_IN_PROGRESS:delete_in_progress",
    );
    expect(mocks.connectInstance).not.toHaveBeenCalled();
    expect(mocks.createInstance).not.toHaveBeenCalled();

    providerDelete.resolve({});
    await expect(deletion).resolves.toEqual({ state: "NO_INSTANCE" });
    expect(mocks.shop.whatsapp_instance_name).toBeNull();
  });

  it("logout pendente bloqueia DELETE; depois DELETE e create avançam sem toque tardio", async () => {
    const providerLogout = deferred<Record<string, never>>();
    mocks.logoutInstance.mockReturnValueOnce(providerLogout.promise);

    const logout = disconnectEvolution("shop-1", "owner-logout");
    await vi.waitFor(() => expect(mocks.logoutInstance).toHaveBeenCalledTimes(1));

    const generationWhileLogoutPending = mocks.operation.generation;
    await expect(deleteEvolutionInstance("shop-1", "owner-delete")).rejects.toThrow(
      "EVOLUTION_OPERATION_IN_PROGRESS:disconnect_in_progress",
    );
    expect(mocks.operation.generation).toBe(generationWhileLogoutPending);
    expect(mocks.deleteInstance).not.toHaveBeenCalled();

    providerLogout.resolve({});
    await expect(logout).resolves.toMatchObject({
      instanceName: "barber-barbaeragoias",
      state: "DISCONNECTED",
    });
    expect(mocks.shop.whatsapp_status).toBe("disconnected");

    await expect(deleteEvolutionInstance("shop-1", "owner-delete")).resolves.toEqual({
      state: "NO_INSTANCE",
    });
    mocks.createInstance.mockResolvedValue({ base64: "new-qr" });
    mocks.getConnectionState.mockResolvedValueOnce({ state: "connecting" });
    const recreated = await createEvolutionInstance("shop-1", "owner-create");

    expect(recreated).toMatchObject({ instanceName: "dz23_shop1", state: "QR_PENDING" });
    expect(mocks.shop).toMatchObject({
      whatsapp_instance_name: "dz23_shop1",
      whatsapp_status: "connecting",
    });
    expect(mocks.logoutInstance).toHaveBeenCalledTimes(1);
    expect(mocks.deleteInstance).toHaveBeenCalledTimes(1);
  });

  it("logout pendente numa loja não bloqueia o DELETE da OUTRA loja com o mesmo nome de instância", async () => {
    mocks.outraLojaTocada = true;
    const providerLogout = deferred<Record<string, never>>();
    mocks.logoutInstance.mockReturnValueOnce(providerLogout.promise);

    const logout = disconnectEvolution("shop-1", "owner-1");
    await vi.waitFor(() => expect(mocks.logoutInstance).toHaveBeenCalledTimes(1));
    const lease1 = { ...mocks.ops["shop-1"]! };
    expect(lease1.token).not.toBeNull();

    // a outra loja apaga a SUA instância enquanto a loja 1 desconecta
    await expect(deleteEvolutionInstance("shop-2", "owner-2")).resolves.toEqual({
      state: "NO_INSTANCE",
    });
    // cada loja falou com o provedor só sobre a sua instância
    expect(mocks.logoutInstance.mock.calls).toEqual([["barber-barbaeragoias"]]);
    expect(mocks.deleteInstance.mock.calls).toEqual([["barber-outra-loja"]]);
    expect(outraLoja()).toMatchObject({ whatsapp_instance_name: null });
    // a operação da loja 1 seguiu intacta (lease, geração e intenção)
    expect(mocks.ops["shop-1"]).toEqual(lease1);
    expect(mocks.shop.whatsapp_instance_name).toBe("barber-barbaeragoias");

    providerLogout.resolve({});
    await expect(logout).resolves.toMatchObject({ state: "DISCONNECTED" });
    expect(mocks.ops["shop-1"]!.token).toBeNull();
    // cada auditoria com a sua loja
    expect(mocks.audits).toContainEqual(
      expect.objectContaining({
        action: "instance_deleted",
        shop_id: "shop-2",
        user_id: "owner-2",
      }),
    );
    expect(
      mocks.audits.filter((x) => x.user_id === "owner-1").every((x) => x.shop_id === "shop-1"),
    ).toBe(true);
  });

  it("vínculo trocado durante o logout: a finalização é recusada e nada vira 'desconectado'", async () => {
    const providerLogout = deferred<Record<string, never>>();
    mocks.shop.whatsapp_status = "connected";
    mocks.logoutInstance.mockReturnValueOnce(providerLogout.promise);

    const logout = disconnectEvolution("shop-1", "owner-logout");
    await vi.waitFor(() => expect(mocks.logoutInstance).toHaveBeenCalledTimes(1));
    // outro processo publicou outra instância para a loja no meio do logout
    mocks.shop.whatsapp_instance_name = "dz23_shop1_nova";
    providerLogout.resolve({});

    await expect(logout).rejects.toThrow(/instance_binding_changed/);
    // a operação não ficou presa: foi liberada depois da finalização recusada
    expect(mocks.ops["shop-1"]!.token).toBeNull();
    expect(mocks.shop).toMatchObject({
      whatsapp_instance_name: "dz23_shop1_nova",
      whatsapp_status: "connected",
    });
    expect(mocks.audits).not.toContainEqual(
      expect.objectContaining({ action: "disconnected", user_id: "owner-logout" }),
    );
  });

  it("falha de logout libera lease sem persistir ou auditar sucesso", async () => {
    const outage = new Error("provider logout timeout");
    mocks.shop.whatsapp_status = "connected";
    mocks.logoutInstance.mockRejectedValueOnce(outage);

    await expect(disconnectEvolution("shop-1", "owner-logout")).rejects.toBe(outage);

    expect(mocks.operation.token).toBeNull();
    expect(mocks.operation.desired).toBe("present");
    expect(mocks.shop).toMatchObject({
      whatsapp_instance_name: "barber-barbaeragoias",
      whatsapp_status: "connected",
    });
    expect(mocks.audits).not.toContainEqual(
      expect.objectContaining({ action: "disconnected", user_id: "owner-logout" }),
    );
  });
});
