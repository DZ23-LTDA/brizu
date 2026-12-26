import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  conferirEscopoDaThread,
  conferirThread,
  conferirThreadDaLoja,
  podeUsarEscopo,
  temVinculoComLoja,
} from "@/lib/sofia/sofia-thread-escopo.server";

type Banco = {
  threads: Array<{ id: string; user_id: string; shop_id: string | null }>;
  membros: Array<{ user_id: string; shop_id: string }>;
  clientes: Array<{
    id: string;
    auth_user_id: string | null;
    user_id?: string | null;
    shop_id: string;
  }>;
  profissionais: Array<{ shop_id: string; active: boolean }>;
  superAdmins?: string[];
};

// Supabase de mentira: só as consultas que o helper faz, filtrando de verdade.
function supabaseDe(banco: Banco) {
  const tabela = (nome: string): Array<Record<string, unknown>> =>
    nome === "sofia_threads"
      ? banco.threads
      : nome === "shop_members"
        ? banco.membros
        : nome === "clients"
          ? banco.clientes
          : [];
  return {
    from(nome: string) {
      const filtros: Array<[string, unknown]> = [];
      const q = {
        select: () => q,
        limit: () => q,
        eq: (col: string, val: unknown) => {
          filtros.push([col, val]);
          return q;
        },
        maybeSingle: () =>
          Promise.resolve({
            data: tabela(nome).find((r) => filtros.every(([c, v]) => r[c] === v)) ?? null,
            error: null,
          }),
      };
      return q;
    },
    rpc: (nome: string, args?: { _shop_id?: string; _user_id: string }) =>
      Promise.resolve(
        nome === "has_role"
          ? { data: (banco.superAdmins ?? []).includes(args!._user_id), error: null }
          : nome === "is_shop_member"
            ? {
                data: banco.membros.some(
                  (m) => m.shop_id === args!._shop_id && m.user_id === args!._user_id,
                ),
                error: null,
              }
            : { data: banco.profissionais, error: null },
      ),
  } as never;
}

const ANA = "11111111-1111-1111-1111-111111111111";
const BIA = "22222222-2222-2222-2222-222222222222";
const LOJA_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const LOJA_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

const banco: Banco = {
  threads: [
    { id: "t-ana-a", user_id: ANA, shop_id: LOJA_A },
    { id: "t-ana-geral", user_id: ANA, shop_id: null },
    { id: "t-bia-a", user_id: BIA, shop_id: LOJA_A },
  ],
  // Ana é equipe da A e da B; Bia é só cliente da A
  membros: [
    { user_id: ANA, shop_id: LOJA_A },
    { user_id: ANA, shop_id: LOJA_B },
  ],
  clientes: [{ id: "c1", auth_user_id: BIA, shop_id: LOJA_A }],
  profissionais: [],
};

describe("Escopo da conversa da Sofia (servidor)", () => {
  it("caso feliz: conversa da pessoa, da loja pedida, com vínculo", async () => {
    await expect(
      conferirThreadDaLoja(supabaseDe(banco), { threadId: "t-ana-a", userId: ANA, shopId: LOJA_A }),
    ).resolves.toEqual({ ok: true });
  });

  it("conversa de outra loja é recusada (mesmo a pessoa sendo da equipe das duas)", async () => {
    await expect(
      conferirThreadDaLoja(supabaseDe(banco), { threadId: "t-ana-a", userId: ANA, shopId: LOJA_B }),
    ).resolves.toEqual({ ok: false, motivo: "outra_loja" });
  });

  it("conversa de outra pessoa é recusada como não encontrada", async () => {
    await expect(
      conferirThreadDaLoja(supabaseDe(banco), { threadId: "t-bia-a", userId: ANA, shopId: LOJA_A }),
    ).resolves.toEqual({ ok: false, motivo: "nao_encontrada" });
  });

  it("conversa inexistente é recusada", async () => {
    await expect(
      conferirThread(supabaseDe(banco), { threadId: "t-nao-existe", userId: ANA, shopId: LOJA_A }),
    ).resolves.toEqual({ ok: false, motivo: "nao_encontrada" });
  });

  it("conversa de plataforma (sem loja) é recusada dentro de uma loja e vale sem loja", async () => {
    await expect(
      conferirThreadDaLoja(supabaseDe(banco), {
        threadId: "t-ana-geral",
        userId: ANA,
        shopId: LOJA_B,
      }),
    ).resolves.toEqual({ ok: false, motivo: "outra_loja" });
    await expect(
      conferirThread(supabaseDe(banco), { threadId: "t-ana-geral", userId: ANA, shopId: null }),
    ).resolves.toEqual({ ok: true });
  });

  it("conversa da loja, mas sem vínculo atual com ela, é recusada", async () => {
    const semVinculo: Banco = { ...banco, membros: [] };
    await expect(
      conferirThreadDaLoja(supabaseDe(semVinculo), {
        threadId: "t-ana-a",
        userId: ANA,
        shopId: LOJA_A,
      }),
    ).resolves.toEqual({ ok: false, motivo: "sem_vinculo" });
  });
  it("vínculo: cliente conta só por auth_user_id (como no chat); profissional só se ativo", async () => {
    const porUser: Banco = {
      ...banco,
      clientes: [{ id: "c2", auth_user_id: null, user_id: ANA, shop_id: LOJA_B }],
      membros: [],
    };
    await expect(
      temVinculoComLoja(supabaseDe(porUser), { userId: ANA, shopId: LOJA_B }),
    ).resolves.toBe(false);
    await expect(
      temVinculoComLoja(supabaseDe(banco), { userId: BIA, shopId: LOJA_A }),
    ).resolves.toBe(true);
    const soProfissional: Banco = {
      ...banco,
      membros: [],
      clientes: [],
      profissionais: [{ shop_id: LOJA_B, active: false }],
    };
    await expect(
      temVinculoComLoja(supabaseDe(soProfissional), { userId: ANA, shopId: LOJA_B }),
    ).resolves.toBe(false);
    soProfissional.profissionais = [{ shop_id: LOJA_B, active: true }];
    await expect(
      temVinculoComLoja(supabaseDe(soProfissional), { userId: ANA, shopId: LOJA_B }),
    ).resolves.toBe(true);
  });
});

describe("Conversa de plataforma (sem loja)", () => {
  it("super_admin dono da conversa passa", async () => {
    await expect(
      conferirEscopoDaThread(supabaseDe({ ...banco, superAdmins: [ANA] }), {
        threadId: "t-ana-geral",
        userId: ANA,
        shopId: null,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("quem não é super_admin é recusado, mesmo sendo dono da conversa", async () => {
    await expect(
      conferirEscopoDaThread(supabaseDe(banco), {
        threadId: "t-ana-geral",
        userId: ANA,
        shopId: null,
      }),
    ).resolves.toEqual({ ok: false, motivo: "sem_vinculo" });
  });

  it("conversa de loja não abre como plataforma", async () => {
    await expect(
      conferirEscopoDaThread(supabaseDe({ ...banco, superAdmins: [ANA] }), {
        threadId: "t-ana-a",
        userId: ANA,
        shopId: null,
      }),
    ).resolves.toEqual({ ok: false, motivo: "outra_loja" });
  });
});
describe("super_admin em conversa de loja", () => {
  it("sem vínculo com a loja é recusado (mesma regra do chat; o RLS seria mais largo)", async () => {
    const semVinculo: Banco = { ...banco, membros: [], superAdmins: [ANA] };
    await expect(
      conferirThreadDaLoja(supabaseDe(semVinculo), {
        threadId: "t-ana-a",
        userId: ANA,
        shopId: LOJA_A,
      }),
    ).resolves.toEqual({ ok: false, motivo: "sem_vinculo" });
  });
});

describe("Escopo para listar, criar e apagar conversas", () => {
  it("com loja: só quem tem vínculo; sem loja: só super_admin", async () => {
    await expect(podeUsarEscopo(supabaseDe(banco), { userId: ANA, shopId: LOJA_A })).resolves.toBe(
      true,
    );
    await expect(
      podeUsarEscopo(supabaseDe(banco), {
        userId: ANA,
        shopId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      }),
    ).resolves.toBe(false);
    await expect(podeUsarEscopo(supabaseDe(banco), { userId: ANA, shopId: null })).resolves.toBe(
      false,
    );
    await expect(
      podeUsarEscopo(supabaseDe({ ...banco, superAdmins: [ANA] }), { userId: ANA, shopId: null }),
    ).resolves.toBe(true);
  });
});
describe("Onde a conferência roda", () => {
  const chat = readFileSync("src/routes/api/sofia/chat.ts", "utf8");
  const threads = readFileSync("src/lib/sofia/sofia-threads.functions.ts", "utf8");

  it("a rota do chat confere a conversa logo depois de resolver a loja, antes de briefing e ferramentas", () => {
    const resolvido = chat.indexOf("} = resolved;");
    const confere = chat.indexOf("conferirEscopoDaThread(supabase, { threadId, userId, shopId })");
    const briefing = chat.indexOf("buildSofiaBriefing({");
    const plano = chat.indexOf('"brizu_recurso_liberado"');
    expect(resolvido).toBeGreaterThan(0);
    expect(confere).toBeGreaterThan(resolvido);
    expect(confere).toBeLessThan(plano);
    expect(confere).toBeLessThan(briefing);
    // a conferência antiga (só dono, no meio do handler) saiu
    expect(chat).not.toContain('.select("id, user_id")');
  });

  it("o histórico exige a loja e confere conversa + vínculo no servidor", () => {
    expect(threads).toMatch(
      /threadId: z\.string\(\)\.uuid\(\), shopId: z\.string\(\)\.uuid\(\)\.nullable\(\)/,
    );
    expect(threads).toContain("conferirEscopoDaThread(context.supabase");
  });
  it("listar, criar e apagar aplicam a mesma regra no servidor", () => {
    const lista = threads.slice(threads.indexOf("export const listSofiaThreads"));
    expect(lista.slice(0, lista.indexOf("export const createSofiaThread"))).toContain(
      "podeUsarEscopo(",
    );
    const cria = threads.slice(threads.indexOf("export const createSofiaThread"));
    expect(cria.slice(0, cria.indexOf("export const getSofiaThreadMessages"))).toContain(
      "podeUsarEscopo(",
    );
    const apaga = threads.slice(threads.indexOf("export const deleteSofiaThread"));
    expect(apaga).toContain("conferirEscopoDaThread(");
    expect(apaga).toContain('.eq("user_id", context.userId)');
  });

  it("no chat, falha de banco na resolução de contexto vira 503 antes de derivar o papel", () => {
    const erro = chat.indexOf("rolesRes.error || membersRes.error");
    const papel = chat.indexOf("const roles = (rolesRes.data");
    expect(erro).toBeGreaterThan(0);
    expect(erro).toBeLessThan(papel);
  });
});
