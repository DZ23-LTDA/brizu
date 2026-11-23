import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const missing = new Error("provider instance missing");
  return {
    missing,
    shop: {
      whatsapp_instance_name: "barber-barbaeragoias" as string | null,
      whatsapp_status: "disconnected",
    },
    operation: {
      generation: 0,
      desired: "present" as "present" | "absent" | "disconnecting",
      token: null as string | null,
    },
    audits: [] as Array<Record<string, unknown>>,
    getConnectionState: vi.fn(),
    createInstance: vi.fn(),
    connectInstance: vi.fn(),
    deleteInstance: vi.fn(),
    logoutInstance: vi.fn(),
    setWebhook: vi.fn(),
    buildWebhookUrl: vi.fn((name: string) => `https://barber.example/webhook/${name}`),
    ensureShopWebhookSecret: vi.fn(),
  };
});

function operationRpc(name: string, args: Record<string, unknown>) {
  if (name === "capture_evolution_status_probe") {
    return Promise.resolve({
      data: {
        captured: true,
        generation: mocks.operation.generation,
        instance_name: mocks.shop.whatsapp_instance_name,
        status: mocks.shop.whatsapp_status,
        desired_state: mocks.operation.desired,
        lease_active: mocks.operation.token !== null,
      },
      error: null,
    });
  }
  if (name === "apply_evolution_status_probe") {
    const sameGeneration = mocks.operation.generation === args._generation;
    const sameBinding = mocks.shop.whatsapp_instance_name === args._instance_name;
    const applied =
      sameGeneration &&
      sameBinding &&
      mocks.operation.desired === "present" &&
      !mocks.operation.token;
    if (applied) mocks.shop.whatsapp_status = args._status as string;
    return Promise.resolve({
      data: {
        applied,
        reason: !sameGeneration
          ? "generation_changed"
          : !sameBinding
            ? "binding_changed"
            : mocks.operation.token
              ? "lease_active"
              : mocks.operation.desired !== "present"
                ? "desired_state_changed"
                : undefined,
        generation: mocks.operation.generation,
        instance_name: mocks.shop.whatsapp_instance_name,
        status: mocks.shop.whatsapp_status,
      },
      error: null,
    });
  }
  const intent = args._intent as "present" | "absent" | "disconnecting" | undefined;
  if (name === "claim_evolution_instance_operation") {
    if (
      intent === "present" &&
      (mocks.operation.token ||
        (mocks.operation.desired === "absent" && mocks.shop.whatsapp_instance_name))
    ) {
      return Promise.resolve({
        data: {
          claimed: false,
          generation: mocks.operation.generation,
          desired_state: mocks.operation.desired,
          reason: mocks.operation.token
            ? mocks.operation.desired === "disconnecting"
              ? "disconnect_in_progress"
              : "delete_in_progress"
            : "delete_pending",
        },
        error: null,
      });
    }
    if (
      intent === "absent" &&
      ["absent", "disconnecting"].includes(mocks.operation.desired) &&
      mocks.operation.token
    ) {
      return Promise.resolve({
        data: {
          claimed: false,
          generation: mocks.operation.generation,
          desired_state: mocks.operation.desired,
          reason:
            mocks.operation.desired === "disconnecting"
              ? "disconnect_in_progress"
              : "delete_in_progress",
        },
        error: null,
      });
    }
    if (intent === "disconnecting" && mocks.operation.token) {
      return Promise.resolve({
        data: {
          claimed: false,
          generation: mocks.operation.generation,
          desired_state: mocks.operation.desired,
          reason: "operation_in_progress",
        },
        error: null,
      });
    }
    mocks.operation.generation += 1;
    mocks.operation.desired = intent!;
    mocks.operation.token = args._token as string;
    return Promise.resolve({
      data: {
        claimed: true,
        generation: mocks.operation.generation,
        desired_state: mocks.operation.desired,
      },
      error: null,
    });
  }
  if (name === "finalize_evolution_instance_operation") {
    const completed =
      mocks.operation.token === args._token &&
      mocks.operation.generation === args._generation &&
      mocks.operation.desired === intent;
    if (completed) {
      if (intent === "present") {
        mocks.shop.whatsapp_instance_name = args._instance_name as string;
        mocks.shop.whatsapp_status = "connecting";
      } else if (intent === "absent") {
        mocks.shop.whatsapp_instance_name = null;
        mocks.shop.whatsapp_status = "disconnected";
      } else {
        mocks.shop.whatsapp_status = "disconnected";
        mocks.operation.desired = "present";
      }
      mocks.operation.token = null;
    }
    return Promise.resolve({
      data: {
        completed,
        generation: mocks.operation.generation,
        desired_state: mocks.operation.desired,
      },
      error: null,
    });
  }
  if (name === "release_evolution_instance_operation") {
    const released =
      mocks.operation.token === args._token && mocks.operation.generation === args._generation;
    if (released) {
      if (mocks.operation.desired === "disconnecting") mocks.operation.desired = "present";
      mocks.operation.token = null;
    }
    return Promise.resolve({
      data: {
        released,
        generation: mocks.operation.generation,
        desired_state: mocks.operation.desired,
      },
      error: null,
    });
  }
  throw new Error(`unexpected rpc ${name}`);
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: vi.fn((name: string, args: Record<string, unknown>) => operationRpc(name, args)),
    from: (table: string) => {
      if (table === "shops") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { ...mocks.shop }, error: null }),
            }),
          }),
          update: (values: Record<string, unknown>) => ({
            eq: async () => {
              Object.assign(mocks.shop, values);
              return { error: null };
            },
          }),
        };
      }
      if (table === "whatsapp_audit_logs") {
        return {
          insert: async (values: Record<string, unknown>) => {
            mocks.audits.push(values);
            return { error: null };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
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
}));

vi.mock("@/lib/evolution.functions", () => ({
  ensureShopWebhookSecret: mocks.ensureShopWebhookSecret,
}));

import {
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
  beforeEach(() => {
    mocks.shop.whatsapp_instance_name = "barber-barbaeragoias";
    mocks.shop.whatsapp_status = "disconnected";
    mocks.operation.generation = 0;
    mocks.operation.desired = "present";
    mocks.operation.token = null;
    mocks.audits.length = 0;
    vi.clearAllMocks();
    mocks.ensureShopWebhookSecret.mockResolvedValue("shop-webhook-secret");
    mocks.setWebhook.mockResolvedValue({});
    mocks.deleteInstance.mockResolvedValue({});
    mocks.logoutInstance.mockResolvedValue({});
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
