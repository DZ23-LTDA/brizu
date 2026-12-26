import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));

import { horariosAConferir } from "@/lib/horario/horario-a-conferir.server";

describe("horários que podem ser de quem usava o número antes (3278)", () => {
  // com chaves: devolver o mock faria o vitest chamá-lo como limpeza
  beforeEach(() => {
    rpc.mockReset();
  });

  it("devolve só o que o banco apontou", async () => {
    rpc.mockResolvedValue({ data: ["b"], error: null });
    expect([...(await horariosAConferir(["a", "b"]))]).toEqual(["b"]);
    expect(rpc).toHaveBeenCalledWith("brizu_horarios_a_conferir", { _appointment_ids: ["a", "b"] });
  });

  it.each([
    ["erro do banco", () => rpc.mockResolvedValue({ data: null, error: { message: "caiu" } })],
    ["resposta vazia", () => rpc.mockResolvedValue({ data: null, error: null })],
    ["queda da rede", () => rpc.mockRejectedValue(new Error("rede"))],
  ])("%s: todos ficam a conferir", async (_nome, falha) => {
    falha();
    expect([...(await horariosAConferir(["a", "b"]))]).toEqual(["a", "b"]);
  });

  it("sem horário nenhum, não pergunta", async () => {
    expect((await horariosAConferir([])).size).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });
});
