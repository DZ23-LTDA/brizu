/**
 * O navegador se apresenta uma vez por sessão, com o mesmo segredo, e nunca atrapalha a entrada (20261124003434).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { esperarAparelhoNaSessaoNova, reconhecerAparelho } from "@/lib/conta/reconhecer-aparelho";

const token = (sessao?: string) => `x.${btoa(JSON.stringify({ session_id: sessao }))}.x`;
const rpc = vi.fn();
const segredos = () => rpc.mock.calls.map((c) => (c[1] as { _segredo: string })._segredo);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  rpc.mockReset().mockResolvedValue({ error: null });
});

afterEach(() => vi.useRealTimers());

describe("reconhecer aparelho", () => {
  it("na sessão nova, espera o banco, e no máximo 3 segundos", async () => {
    vi.useFakeTimers();
    rpc.mockReturnValue(new Promise(() => {}));
    const fim = vi.fn();
    void esperarAparelhoNaSessaoNova({ rpc }, token("presa")).then(fim);
    await vi.advanceTimersByTimeAsync(2999);
    expect(fim).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fim).toHaveBeenCalledOnce();
  });

  it("sorteia o segredo uma vez e o repete nas sessões seguintes", async () => {
    await reconhecerAparelho({ rpc }, token("s1"));
    await reconhecerAparelho({ rpc }, token("s2"));
    expect(segredos()[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(segredos()).toEqual([segredos()[0], segredos()[0]]);
  });

  it("na mesma sessão pergunta uma vez só, mesmo com duas chamadas ao mesmo tempo", async () => {
    const primeira = reconhecerAparelho({ rpc }, token("s1"));
    const segunda = reconhecerAparelho({ rpc }, token("s1"));
    await primeira;
    await segunda;
    await reconhecerAparelho({ rpc }, token("s1"));
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("falhou: tenta de novo depois, sem erro para quem chama", async () => {
    rpc.mockResolvedValueOnce({ error: { message: "x" } }).mockRejectedValueOnce(new Error("rede"));
    await reconhecerAparelho({ rpc }, token("s1"));
    await expect(reconhecerAparelho({ rpc }, token("s1"))).resolves.toBeUndefined();
    await reconhecerAparelho({ rpc }, token("s1"));
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it("ATAQUE: na aba do suporte, o computador de quem atende não vira aparelho da pessoa", async () => {
    sessionStorage.setItem("brizu-suporte", "1");
    await reconhecerAparelho({ rpc }, token("s1"));
    expect(rpc).not.toHaveBeenCalled();
    expect(localStorage).toHaveLength(0);
  });

  it("segredo estragado é trocado; token sem sessão não chama o banco", async () => {
    localStorage.setItem("brizu:aparelho", "torto");
    await reconhecerAparelho({ rpc }, token("s1"));
    expect(segredos()[0]).toMatch(/^[0-9a-f]{64}$/);
    await reconhecerAparelho({ rpc }, token());
    await reconhecerAparelho({ rpc }, "lixo");
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
