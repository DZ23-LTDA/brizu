import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));

import {
  applyEvolutionStatusSnapshot,
  captureEvolutionStatusSnapshot,
} from "@/lib/atendimento/evolution-status-fence.server";

const LOJA = "aaaaaaaa-0000-4000-8000-00000000000a";

beforeEach(() => {
  rpc.mockReset();
});

describe("leitura do status (fence)", () => {
  it("loja com instância e sem lease: a captura só lê e a aplicação não grava", async () => {
    // o banco responde assim quando a loja não tem linha de lease (ler não cria lease)
    rpc.mockResolvedValueOnce({
      data: {
        captured: true,
        generation: null,
        instance_name: "dz23_aaaaaaaa0000400080000000",
        status: "disconnected",
        desired_state: null,
        lease_active: false,
      },
      error: null,
    });

    const snapshot = await captureEvolutionStatusSnapshot(LOJA);

    expect(snapshot).toEqual({
      generation: null,
      instanceName: "dz23_aaaaaaaa0000400080000000",
      status: "disconnected",
      desiredState: null,
      leaseActive: false,
    });
    // a captura é a única chamada: nenhuma aplicação é tentada sem cerca
    expect(rpc).toHaveBeenCalledTimes(1);

    // aplicar sem lease: o banco aplica só o status (sem criar lease); o retorno é aplicado
    rpc.mockResolvedValueOnce({
      data: {
        applied: true,
        generation: null,
        instance_name: "dz23_aaaaaaaa0000400080000000",
        status: "connected",
      },
      error: null,
    });
    const aplicado = await applyEvolutionStatusSnapshot(LOJA, snapshot!, "connected");
    expect(aplicado.applied).toBe(true);
    expect(rpc).toHaveBeenLastCalledWith(
      "apply_evolution_status_probe",
      expect.objectContaining({ _generation: null, _status: "connected" }),
    );
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("loja com lease: a captura devolve a geração e o estado do lease, sem alterar nada", async () => {
    rpc.mockResolvedValueOnce({
      data: {
        captured: true,
        generation: 7,
        instance_name: "dz23_aaaaaaaa0000400080000000_r2",
        status: "disconnected",
        desired_state: "present",
        lease_active: false,
      },
      error: null,
    });

    const snapshot = await captureEvolutionStatusSnapshot(LOJA);

    expect(snapshot).toEqual({
      generation: 7,
      instanceName: "dz23_aaaaaaaa0000400080000000_r2",
      status: "disconnected",
      desiredState: "present",
      leaseActive: false,
    });
  });

  it("resposta sem geração nem estado, quando há lease, continua sendo erro", async () => {
    rpc.mockResolvedValueOnce({
      data: {
        captured: true,
        generation: "7",
        instance_name: "dz23_aaaaaaaa0000400080000000_r2",
        status: "disconnected",
        desired_state: "present",
        lease_active: false,
      },
      error: null,
    });

    await expect(captureEvolutionStatusSnapshot(LOJA)).rejects.toThrow("invalid_result");
  });
});
