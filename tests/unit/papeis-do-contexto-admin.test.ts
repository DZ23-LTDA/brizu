import { describe, expect, it, vi } from "vitest";
import {
  consultaDeContextoSupabase,
  lerChaveDeContexto,
  papeisDoContextoAtivoAdmin,
  type ConsultaDeContexto,
} from "@/lib/conta/papeis-do-contexto-admin";

function consulta(
  membro: { role: string | null } | null,
  loja: { id: string } | null = { id: "loja-b" },
  erro?: "membro" | "loja" | "rejeita",
): ConsultaDeContexto & { chamadas: string[] } {
  const chamadas: string[] = [];
  return {
    chamadas,
    membroDaLoja: vi.fn(async (userId: string, shopId: string) => {
      chamadas.push(`membro ${userId} ${shopId}`);
      if (erro === "rejeita") throw new Error("rede");
      return erro === "membro"
        ? { data: null, error: { message: "x" } }
        : { data: membro, error: null };
    }),
    lojaDoMotor: vi.fn(async (shopId: string) => {
      chamadas.push(`loja ${shopId}`);
      return erro === "loja"
        ? { data: null, error: { message: "x" } }
        : { data: loja, error: null };
    }),
  };
}

describe("lerChaveDeContexto", () => {
  it("lê admin:papel:loja e recusa formatos estranhos", () => {
    expect(lerChaveDeContexto("admin:reception:loja-b")).toEqual({
      kind: "admin",
      role: "reception",
      shopId: "loja-b",
    });
    for (const k of [null, "", "admin", "admin:reception", "admin:reception:-", "a:b:c:d", "::"]) {
      expect(lerChaveDeContexto(k)).toBeNull();
    }
  });
});

describe("papeisDoContextoAtivoAdmin (beforeLoad de /admin)", () => {
  it("admin na loja A e recepção na loja ativa B: vale SÓ a recepção (o papel vem do banco)", async () => {
    const c = consulta({ role: "reception" });
    const r = await papeisDoContextoAtivoAdmin({
      userId: "u1",
      papeisDaConta: ["admin", "reception"],
      chaveAtiva: "admin:reception:loja-b",
      consulta: c,
    });
    expect(r).toEqual({ tipo: "papeis", papeis: ["reception"] });
    expect(c.chamadas).toContain("membro u1 loja-b");
  });

  it("super_admin da conta continua valendo junto do papel da loja", async () => {
    const r = await papeisDoContextoAtivoAdmin({
      userId: "u1",
      papeisDaConta: ["super_admin", "admin"],
      chaveAtiva: "admin:manager:loja-b",
      consulta: consulta({ role: "manager" }),
    });
    expect(r).toEqual({ tipo: "papeis", papeis: ["super_admin", "manager"] });
  });

  it("chave forjada (papel da chave ≠ papel no banco) é contexto inválido, não cai na conta", async () => {
    const r = await papeisDoContextoAtivoAdmin({
      userId: "u1",
      papeisDaConta: ["admin", "reception"],
      chaveAtiva: "admin:owner:loja-b",
      consulta: consulta({ role: "reception" }),
    });
    expect(r).toEqual({ tipo: "contexto_invalido" });
  });

  it.each([
    ["não é membro da loja", null, { id: "loja-b" }],
    ["papel de membro que não é de admin", { role: "professional" }, { id: "loja-b" }],
    ["loja de outro motor (fora dos contextos)", { role: "reception" }, null],
  ])("%s → contexto inválido", async (_nome, membro, loja) => {
    const r = await papeisDoContextoAtivoAdmin({
      userId: "u1",
      papeisDaConta: ["admin"],
      chaveAtiva: "admin:reception:loja-b",
      consulta: consulta(membro, loja),
    });
    expect(r).toEqual({ tipo: "contexto_invalido" });
  });

  it.each([null, "professional:professional:loja-b", "customer:customer:-", "lixo"])(
    "sem chave de admin (%p) → sem contexto de admin, sem consultar o banco",
    async (chave) => {
      const c = consulta({ role: "reception" });
      const r = await papeisDoContextoAtivoAdmin({
        userId: "u1",
        papeisDaConta: ["admin"],
        chaveAtiva: chave,
        consulta: c,
      });
      expect(r).toEqual({ tipo: "sem_contexto_admin" });
      expect(c.chamadas).toEqual([]);
    },
  );

  it.each(["membro", "loja", "rejeita"] as const)(
    "erro ao ler o banco (%s) → falha",
    async (erro) => {
      const r = await papeisDoContextoAtivoAdmin({
        userId: "u1",
        papeisDaConta: ["admin"],
        chaveAtiva: "admin:reception:loja-b",
        consulta: consulta({ role: "reception" }, { id: "loja-b" }, erro),
      });
      expect(r).toEqual({ tipo: "falha" });
    },
  );
});

describe("consultaDeContextoSupabase", () => {
  function supabaseFalso(linhas: Record<string, unknown[]>) {
    const filtros: Array<[string, string, string]> = [];
    return {
      filtros,
      from: (tabela: string) => {
        const q = {
          select: () => q,
          eq: (c: string, v: string) => {
            filtros.push([tabela, c, v]);
            return q;
          },
          limit: (n: number) => Promise.resolve({ data: linhas[tabela]!.slice(0, n), error: null }),
        };
        return q;
      },
    };
  }

  it("linha repetida da pessoa na loja não vira erro: vale a primeira", async () => {
    const sb = supabaseFalso({
      shop_members: [{ role: "reception" }, { role: "reception" }],
      shops: [{ id: "loja-b" }],
    });
    const c = consultaDeContextoSupabase(sb);
    expect(await c.membroDaLoja("u1", "loja-b")).toEqual({
      data: { role: "reception" },
      error: null,
    });
    expect(sb.filtros).toEqual(
      expect.arrayContaining([
        ["shop_members", "user_id", "u1"],
        ["shop_members", "shop_id", "loja-b"],
      ]),
    );
  });

  it("a loja tem de ser do motor de agenda (o mesmo filtro do useUserContexts)", async () => {
    const sb = supabaseFalso({ shop_members: [], shops: [] });
    const c = consultaDeContextoSupabase(sb);
    expect(await c.lojaDoMotor("loja-b")).toEqual({ data: null, error: null });
    expect(sb.filtros).toEqual(
      expect.arrayContaining([
        ["shops", "id", "loja-b"],
        ["shops", "business_type", "barbearia"],
      ]),
    );
  });
});
