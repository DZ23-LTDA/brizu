import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type PersistedEvolutionStatus = "connected" | "connecting" | "disconnected";

export interface EvolutionStatusSnapshot {
  generation: number;
  instanceName: string | null;
  status: PersistedEvolutionStatus;
  desiredState: "present" | "absent" | "disconnecting";
  leaseActive: boolean;
}

export interface EvolutionStatusApplyResult {
  applied: boolean;
  reason?: string;
  generation?: number;
  instanceName?: string | null;
  status?: PersistedEvolutionStatus;
}

type SnapshotRpcResult = {
  captured?: boolean;
  reason?: string;
  generation?: number;
  instance_name?: string | null;
  status?: PersistedEvolutionStatus;
  desired_state?: EvolutionStatusSnapshot["desiredState"];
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
  const { data, error } = await supabaseAdmin.rpc(
    "capture_evolution_status_probe" as never,
    {
      _shop_id: shopId,
    } as never,
  );
  if (error) throw new Error(`evolution_status_capture_failed: ${error.message}`);
  const result = data as unknown as SnapshotRpcResult;
  if (!result?.captured) {
    if (result?.reason === "shop_not_found") return null;
    throw new Error(`evolution_status_capture_failed: ${result?.reason ?? "invalid_result"}`);
  }
  if (
    typeof result.generation !== "number" ||
    !result.status ||
    !result.desired_state ||
    typeof result.lease_active !== "boolean"
  ) {
    throw new Error("evolution_status_capture_failed: invalid_result");
  }
  return {
    generation: result.generation,
    instanceName: result.instance_name?.trim() || null,
    status: result.status,
    desiredState: result.desired_state,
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
  const { data, error } = await supabaseAdmin.rpc(
    "apply_evolution_status_probe" as never,
    {
      _shop_id: shopId,
      _instance_name: snapshot.instanceName,
      _generation: snapshot.generation,
      _status: status,
    } as never,
  );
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
