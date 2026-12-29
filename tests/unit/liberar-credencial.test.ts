import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
import { avisoDaLiberacao, liberarCredencial } from "@/lib/conta/liberar-credencial";

describe("liberação antes de trocar uma credencial (20261124003572)", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it.each([
    ["sem segundo fator", { data: { situacao: "livre" }, error: null }, { situacao: "pode" }],
    [
      "liberada, com o segredo",
      { data: { situacao: "liberada", segredo: "s" }, error: null },
      { situacao: "pode", segredo: "s" },
    ],
    ["falta o fator", { data: { situacao: "confirmar" }, error: null }, { situacao: "confirmar" }],
    [
      "entrou só com a senha: a API recusa antes",
      { data: null, error: { message: "falta_segundo_fator" } },
      { situacao: "confirmar" },
    ],
    [
      "aparelho a confirmar",
      { data: { situacao: "aparelho" }, error: null },
      { situacao: "aparelho" },
    ],
    [
      "o e-mail da conta acabou de ser concluído",
      { data: { situacao: "aguarde" }, error: null },
      { situacao: "aguarde" },
    ],
    ["o banco falhou", { data: null, error: { message: "caiu" } }, { situacao: "sem-resposta" }],
    ["resposta desconhecida", { data: true, error: null }, { situacao: "sem-resposta" }],
    ["resposta vazia", { data: null, error: null }, { situacao: "sem-resposta" }],
  ])("%s", async (_n, resposta, espera) => {
    rpc.mockResolvedValue(resposta);
    expect(await liberarCredencial("telefone", "5511900001111")).toEqual(espera);
    expect(rpc).toHaveBeenCalledWith("brizu_liberar_credencial", {
      _tipo: "telefone",
      _valor: "5511900001111",
    });
  });

  it("quem acabou de concluir o e-mail lê quanto esperar", () => {
    expect(avisoDaLiberacao("aguarde")).toBe("Aguarde meio minuto e tente de novo.");
    expect(avisoDaLiberacao("sem-resposta")).toMatch(/^Não foi possível conferir/);
  });

  it("sem rede não afirma nada", async () => {
    rpc.mockRejectedValue(new Error("rede"));
    expect(await liberarCredencial("senha")).toEqual({ situacao: "sem-resposta" });
  });
});
