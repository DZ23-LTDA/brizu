import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...a: unknown[]) => rpc.fn(...a) },
}));

const { definirCanalDeAviso, lerCanaisDeAviso, lerCanaisDoBanco, semNenhumLembrete } =
  await import("@/lib/cliente/canais-de-aviso");

const padrao = { whatsapp: "padrao", push: "padrao", email: "padrao" };

beforeEach(() => {
  rpc.fn.mockReset();
});

describe("lerCanaisDoBanco", () => {
  it("aceita as três leituras de cada canal", () => {
    for (const v of ["padrao", "sempre", "nunca"]) {
      expect(lerCanaisDoBanco({ ...padrao, email: v })?.email).toBe(v);
    }
  });

  it("forma inesperada vira null, nunca 'tudo padrão'", () => {
    expect(lerCanaisDoBanco(null)).toBeNull();
    expect(lerCanaisDoBanco(undefined)).toBeNull();
    expect(lerCanaisDoBanco([])).toBeNull();
    expect(lerCanaisDoBanco("padrao")).toBeNull();
    expect(lerCanaisDoBanco({ ...padrao, email: "variado" })).toBeNull();
    expect(lerCanaisDoBanco({ ...padrao, push: "talvez" })).toBeNull();
    expect(lerCanaisDoBanco({ whatsapp: "padrao", push: "padrao" })).toBeNull();
  });
});

describe("lerCanaisDeAviso", () => {
  it("chama a função da conta, sem argumento, e devolve a leitura", async () => {
    rpc.fn.mockResolvedValue({ data: padrao, error: null });
    await expect(lerCanaisDeAviso()).resolves.toEqual({ ok: true, canais: padrao });
    expect(rpc.fn).toHaveBeenCalledWith("brizu_meus_canais_de_aviso");
  });

  it("erro do banco, exceção e forma inesperada são falha (nada de 'padrão' inventado)", async () => {
    rpc.fn.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    await expect(lerCanaisDeAviso()).resolves.toEqual({ ok: false });
    rpc.fn.mockRejectedValueOnce(new Error("rede"));
    await expect(lerCanaisDeAviso()).resolves.toEqual({ ok: false });
    rpc.fn.mockResolvedValueOnce({ data: {}, error: null });
    await expect(lerCanaisDeAviso()).resolves.toEqual({ ok: false });
  });
});

describe("definirCanalDeAviso", () => {
  it("manda canal e escolha e devolve o estado novo", async () => {
    rpc.fn.mockResolvedValue({ data: { ...padrao, email: "nunca" }, error: null });
    const r = await definirCanalDeAviso("email", "nunca");
    expect(r).toEqual({ ok: true, canais: { ...padrao, email: "nunca" } });
    expect(rpc.fn).toHaveBeenCalledWith("brizu_definir_canal_de_aviso", {
      _canal: "email",
      _modo: "nunca",
    });
  });

  it("falha do banco não vira sucesso", async () => {
    rpc.fn.mockResolvedValueOnce({ data: null, error: { message: "canal_invalido" } });
    await expect(definirCanalDeAviso("push", "sempre")).resolves.toEqual({ ok: false });
    rpc.fn.mockRejectedValueOnce(new Error("rede"));
    await expect(definirCanalDeAviso("push", "padrao")).resolves.toEqual({ ok: false });
  });
});

describe("semNenhumLembrete", () => {
  it("só quando os três estão em nunca", () => {
    const todos = { whatsapp: "nunca", push: "nunca", email: "nunca" } as const;
    expect(semNenhumLembrete(todos)).toBe(true);
    expect(semNenhumLembrete({ ...todos, push: "padrao" })).toBe(false);
    expect(semNenhumLembrete({ ...todos, email: "sempre" })).toBe(false);
  });
});
