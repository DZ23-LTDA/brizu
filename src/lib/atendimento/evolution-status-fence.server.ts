import { instanciaDaLoja } from "@/lib/atendimento/instancia-da-loja.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type PersistedEvolutionStatus = "connected" | "connecting" | "disconnected";

interface EvolutionStatusSnapshot {
  /** null: a loja não tem linha de lease (nenhuma operação de instância ainda); a leitura não cria. */
  generation: number | null;
  instanceName: string | null;
  status: PersistedEvolutionStatus;
  desiredState: "present" | "absent" | "disconnecting" | null;
  leaseActive: boolean;
}

interface EvolutionStatusApplyResult {
  applied: boolean;
  reason?: string;
  generation?: number;
  instanceName?: string | null;
  status?: PersistedEvolutionStatus;
}

type SnapshotRpcResult = {
  captured?: boolean;
  reason?: string;
  generation?: number | null;
  instance_name?: string | null;
  status?: PersistedEvolutionStatus;
  desired_state?: EvolutionStatusSnapshot["desiredState"] | null;
  lease_active?: boolean;
};

type ApplyRpcResult = {
  applied?: boolean;
  reason?: string;
  generation?: number;
  instance_name?: string | null;
  status?: PersistedEvolutionStatus;
};

export async function captureEvolutionStatusSnapshot(
  shopId: string,
): Promise<EvolutionStatusSnapshot | null> {
  const { data, error } = await supabaseAdmin.rpc("capture_evolution_status_probe", {
    _shop_id: shopId,
  });
  if (error) throw new Error(`evolution_status_capture_failed: ${error.message}`);
  const result = data as unknown as SnapshotRpcResult;
  if (!result?.captured) {
    if (result?.reason === "shop_not_found") return null;
    throw new Error(`evolution_status_capture_failed: ${result?.reason ?? "invalid_result"}`);
  }
  // sem lease (geração e estado desejado nulos), a captura só lê: nada é criado aqui
  const semLease = result.generation === null || result.generation === undefined;
  if (
    (!semLease && typeof result.generation !== "number") ||
    !result.status ||
    (!semLease && !result.desired_state) ||
    typeof result.lease_active !== "boolean"
  ) {
    throw new Error("evolution_status_capture_failed: invalid_result");
  }
  return {
    generation: semLease ? null : (result.generation as number),
    instanceName: instanciaDaLoja(shopId, result.instance_name),
    status: result.status,
    desiredState: semLease ? null : (result.desired_state ?? null),
    leaseActive: result.lease_active,
  };
}

export async function applyEvolutionStatusSnapshot(
  shopId: string,
  snapshot: EvolutionStatusSnapshot,
  status: PersistedEvolutionStatus,
): Promise<EvolutionStatusApplyResult> {
  if (!snapshot.instanceName) {
    return { applied: false, reason: "no_instance", status: snapshot.status };
  }
  const { data, error } = await supabaseAdmin.rpc("apply_evolution_status_probe", {
    _shop_id: shopId,
    _instance_name: snapshot.instanceName,
    // null = loja sem lease (nunca houve operação): o banco aplica só o status, sem criar lease.
    // O tipo gerado do RPC diz number; o parâmetro SQL é anulável (ver a migração 2760).
    _generation: snapshot.generation as number,
    _status: status,
  });
  if (error) throw new Error(`evolution_status_apply_failed: ${error.message}`);
  const result = data as unknown as ApplyRpcResult;
  if (typeof result?.applied !== "boolean") {
    throw new Error("evolution_status_apply_failed: invalid_result");
  }
  return {
    applied: result.applied,
    reason: result.reason,
    generation: result.generation,
    instanceName: result.instance_name,
    status: result.status,
  };
}
