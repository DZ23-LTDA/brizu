import { beforeEach, describe, expect, it, vi } from "vitest";

const { admin, limite, txt } = vi.hoisted(() => ({
  admin: vi.fn(),
  limite: vi.fn(),
  txt: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: admin } }));
vi.mock("@/lib/infra/rate-limit.server", () => ({ checkRateLimit: limite }));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolveTxt = txt;
    cancel = vi.fn();
  },
}));

import { conferirDominio } from "@/lib/loja/dominio-proprio.server";

const LOJA = "11111111-1111-4111-8111-111111111111";
const DONA = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const dominio = { id: ID, dominio: "salao.com.br", codigo: "abc", verificado_em: null };

const daSessao = (lista: unknown, principal = true) => ({
  rpc: vi.fn(async (nome: string) =>
    nome === "is_shop_primary_owner" ? { data: principal, error: null } : lista,
  ),
});
const conferir = (supabase: ReturnType<typeof daSessao>) =>
  conferirDominio(supabase as never, DONA, LOJA, ID);

beforeEach(() => {
  vi.clearAllMocks();
  limite.mockResolvedValue({ allowed: true });
  txt.mockResolvedValue([["brizu-verificacao=abc"]]);
  admin.mockResolvedValue({ data: true, error: null });
});

describe("conferir o domínio da loja", () => {
  const lista = { data: { no_plano: true, dominios: [dominio] }, error: null };

  it("lê o domínio pela sessão da dona e só então marca como conferido", async () => {
    const supabase = daSessao(lista);
    expect(await conferir(supabase)).toBe("conferida");
    expect(supabase.rpc).toHaveBeenCalledWith("brizu_dominios_da_loja", { _shop_id: LOJA });
    expect(txt).toHaveBeenCalledWith("_brizu.salao.com.br");
    expect(admin).toHaveBeenCalledWith("brizu_dominio_verificado", {
      _ator: DONA,
      _id: ID,
      _codigo: "abc",
    });
  });

  it("quem não é a dona principal não lê, não consulta o DNS nem grava", async () => {
    const supabase = daSessao(lista, false);
    await expect(conferir(supabase)).rejects.toBeTruthy();
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(limite).not.toHaveBeenCalled();
    expect(txt).not.toHaveBeenCalled();
    expect(admin).not.toHaveBeenCalled();
  });

  it("quem o banco recusa não dispara consulta de DNS nem grava", async () => {
    const supabase = daSessao({ data: null, error: { code: "42501" } });
    await expect(conferir(supabase)).rejects.toThrow("Não conseguimos conferir agora");
    expect(txt).not.toHaveBeenCalled();
    expect(admin).not.toHaveBeenCalled();
  });

  it("domínio que não é da loja não é consultado", async () => {
    const supabase = daSessao({ data: { no_plano: true, dominios: [] }, error: null });
    expect(await conferir(supabase)).toBe("nao_encontrado");
    expect(txt).not.toHaveBeenCalled();
  });

  it("muitas tentativas param antes do DNS", async () => {
    limite.mockResolvedValue({ allowed: false });
    expect(await conferir(daSessao(lista))).toBe("muitas_tentativas");
    expect(limite).toHaveBeenCalledWith(`conferir-dominio:${LOJA}`, 20, 3600);
    expect(txt).not.toHaveBeenCalled();
  });

  it("registro errado não grava", async () => {
    txt.mockResolvedValue([["brizu-verificacao=outro"]]);
    expect(await conferir(daSessao(lista))).toBe("valor_errado");
    expect(admin).not.toHaveBeenCalled();
  });

  it.each([
    ["o domínio saiu da lista", { no_plano: true, dominios: [] }, "nao_encontrado"],
    [
      "o código venceu",
      { no_plano: true, dominios: [{ ...dominio, vencido: true }] },
      "codigo_vencido",
    ],
    ["o plano deixou de ter o recurso", { no_plano: false, dominios: [dominio] }, "sem_plano"],
  ])("banco que não marca diz o motivo certo: %s", async (_, depois, esperado) => {
    admin.mockResolvedValue({ data: false, error: null });
    let leituras = 0;
    const supabase = {
      rpc: vi.fn(async (nome: string) => {
        if (nome === "is_shop_primary_owner") return { data: true, error: null };
        leituras += 1;
        return leituras === 1 ? lista : { data: depois, error: null };
      }),
    };
    expect(await conferir(supabase)).toBe(esperado);
  });

  it("banco que não marca sem motivo conhecido é erro, não culpa do plano", async () => {
    admin.mockResolvedValue({ data: false, error: null });
    await expect(conferir(daSessao(lista))).rejects.toThrow("Não conseguimos conferir agora");
  });

  it("código já vencido nem consulta o DNS", async () => {
    const vencida = {
      data: { no_plano: true, dominios: [{ ...dominio, vencido: true }] },
      error: null,
    };
    expect(await conferir(daSessao(vencida))).toBe("codigo_vencido");
    expect(txt).not.toHaveBeenCalled();
  });

  it("falha do banco ao marcar é erro", async () => {
    admin.mockResolvedValue({ data: null, error: { code: "XX000" } });
    await expect(conferir(daSessao(lista))).rejects.toThrow("Não conseguimos conferir agora");
  });
});
