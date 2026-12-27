import { describe, expect, it, vi } from "vitest";

import { estadoDaSessao } from "@/lib/conta/sessao-viva";

const com = (resposta: {
  data?: unknown;
  error?: { code?: string; message?: string } | null;
  status?: number;
}) => {
  const rpc = vi.fn(async () => ({ data: null, error: null, ...resposta }));
  return { rpc };
};
const claims = { session_id: "0b0c1a52-6f0a-4a8e-9b0e-6a1b2c3d4e5f" };

describe("sessão do token (R18)", () => {
  it("sem session_id não há o que conferir: nem vai ao banco", async () => {
    const banco = com({ data: false });
    await expect(estadoDaSessao(banco, {})).resolves.toBe("viva");
    expect(banco.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["sessão existe", { data: true }, "viva"],
    ["sessão apagada (sem o gancho: a RPC diz)", { data: false }, "encerrada"],
    ["o gancho recusou", { error: { code: "PT401" }, status: 401 }, "encerrada"],
    ["token recusado pela API", { error: { code: "PGRST301" }, status: 401 }, "encerrada"],
    ["banco fora", { error: { code: "PGRST000" }, status: 503 }, "indisponivel"],
    ["função ausente", { error: { code: "PGRST202" }, status: 404 }, "indisponivel"],
    ["resposta sem valor", { data: null }, "indisponivel"],
  ])("%s", async (_, resposta, quer) => {
    const banco = com(resposta);
    await expect(estadoDaSessao(banco, claims)).resolves.toBe(quer);
    expect(banco.rpc).toHaveBeenCalledWith("brizu_sessao_viva");
  });

  it("o gancho diz que falta o segundo fator", async () => {
    const banco = com({ error: { code: "PT401", message: "falta_segundo_fator" }, status: 401 });
    await expect(estadoDaSessao(banco, claims)).resolves.toBe("falta_fator");
  });

  it("sem o gancho, a segunda pergunta separa quem falta o fator de quem saiu", async () => {
    const rpc = vi.fn(async (nome: string) => ({
      data: nome === "brizu_segundo_fator_pendente",
      error: null,
    }));
    await expect(estadoDaSessao({ rpc }, claims)).resolves.toBe("falta_fator");
  });
});
