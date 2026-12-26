import { beforeEach, describe, expect, it, vi } from "vitest";

// A1b: quem pode receber um atendimento no lugar do profissional atual. SÓ quem opera a agenda (a regra do banco,
// pelo wrapper brizu_escopo_do_ator_na_agenda); ativos, da loja, que atendem o serviço; nunca o próprio atual.

const estado = vi.hoisted(() => ({
  escopo: "operator" as string | null,
  escopoErro: null as string | null,
  vinculos: [{ professional_id: "p2" }, { professional_id: "p3" }] as Array<{
    professional_id: string;
  }>,
  profissionais: [{ id: "p2", name: "Caio" }] as Array<{ id: string; name: string }>,
  erroVinculos: null as string | null,
  filtros: [] as Array<[string, unknown]>,
  rpcArgs: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: unknown) => {
      expect(nome).toBe("brizu_escopo_do_ator_na_agenda");
      estado.rpcArgs.push(args);
      if (estado.escopoErro) return { data: null, error: { message: estado.escopoErro } };
      return { data: estado.escopo, error: null };
    },
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (c: string, v: unknown) => {
        estado.filtros.push([`${tabela}.${c}`, v]);
        return q;
      };
      q.neq = (c: string, v: unknown) => {
        estado.filtros.push([`${tabela}.${c}!=`, v]);
        return q;
      };
      q.in = (c: string, v: unknown) => {
        estado.filtros.push([`${tabela}.${c} in`, v]);
        return q;
      };
      q.order = () => q;
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve(
          tabela === "professional_services"
            ? estado.erroVinculos
              ? { data: null, error: { message: estado.erroVinculos } }
              : { data: estado.vinculos, error: null }
            : { data: estado.profissionais, error: null },
        ).then(ok);
      return q;
    },
  },
}));

const { profissionaisParaTroca } = await import("@/lib/agenda/profissionais-para-troca.server");

const APT = { shop_id: "loja-1", professional_id: "p1", service_id: "s1" };

beforeEach(() => {
  estado.escopo = "operator";
  estado.escopoErro = null;
  estado.erroVinculos = null;
  estado.vinculos = [{ professional_id: "p2" }, { professional_id: "p3" }];
  estado.profissionais = [{ id: "p2", name: "Caio" }];
  estado.filtros = [];
  estado.rpcArgs = [];
});

describe("profissionaisParaTroca", () => {
  it("o operador recebe os ativos da loja que atendem o serviço, sem o atual", async () => {
    const r = await profissionaisParaTroca("user-1", APT);
    expect(r).toEqual([{ id: "p2", name: "Caio" }]);
    expect(estado.rpcArgs).toEqual([
      { _actor_id: "user-1", _shop_id: "loja-1", _professional_id: "p1" },
    ]);
    expect(estado.filtros).toContainEqual(["professional_services.service_id", "s1"]);
    expect(estado.filtros).toContainEqual(["professional_services.shop_id", "loja-1"]);
    expect(estado.filtros).toContainEqual(["professionals.active", true]);
    expect(estado.filtros).toContainEqual(["professionals.shop_id", "loja-1"]);
    expect(estado.filtros).toContainEqual(["professionals.id!=", "p1"]);
    expect(estado.filtros).toContainEqual(["professionals.id in", ["p2", "p3"]]);
  });

  it("o profissional (escopo professional) e quem não tem direito recebem forbidden, sem ler nada", async () => {
    for (const escopo of ["professional", null]) {
      estado.escopo = escopo;
      estado.filtros = [];
      await expect(profissionaisParaTroca("user-1", APT)).rejects.toThrow("forbidden");
      expect(estado.filtros).toEqual([]);
    }
  });

  it("falha ao conferir o direito é erro de servidor, nunca 'pode'", async () => {
    estado.escopoErro = "conexão perdida";
    await expect(profissionaisParaTroca("user-1", APT)).rejects.toThrow("conexão perdida");
  });

  it("serviço sem NENHUM vínculo cadastrado: ninguém atende (a regra das reservas)", async () => {
    estado.vinculos = [];
    expect(await profissionaisParaTroca("user-1", APT)).toEqual([]);
  });

  it("erro ao ler os vínculos não vira lista vazia", async () => {
    estado.erroVinculos = "falhou";
    await expect(profissionaisParaTroca("user-1", APT)).rejects.toThrow("falhou");
  });

  it("atendimento sem profissional: forbidden", async () => {
    await expect(
      profissionaisParaTroca("user-1", { ...APT, professional_id: null }),
    ).rejects.toThrow("forbidden");
  });
});
