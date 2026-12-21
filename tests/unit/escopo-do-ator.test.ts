import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { escopoDoAtorNaAgenda } from "@/lib/agenda/escopo-do-ator.server";

// O direito de pedir horários livres para agendar é o de criar o agendamento (A5): a leitura da regra do
// banco (lock_appointment_actor_scope) para quem só LÊ. Aqui: a matriz de quem pode e quem não pode, e a
// prova de que a lista de papéis é a mesma do SQL.

const ATOR = "ator-1";
const LOJA = "loja-a";
const PROF = "prof-1";

type Dados = {
  dono?: string | null;
  papel?: string | null;
  profissional?: { id: string; user_id: string | null; active: boolean } | null;
  erro?: "shops" | "shop_members" | "professionals";
};

function admin(d: Dados) {
  return {
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => {
        if (d.erro === tabela) return { data: null, error: { message: `falha em ${tabela}` } };
        if (tabela === "shops") return { data: { owner_id: d.dono ?? null }, error: null };
        if (tabela === "shop_members")
          return { data: d.papel ? { role: d.papel } : null, error: null };
        return { data: d.profissional ?? null, error: null };
      };
      return q;
    },
  } as never;
}

const escopo = (d: Dados) => escopoDoAtorNaAgenda(admin(d), ATOR, LOJA, PROF);

describe("escopoDoAtorNaAgenda", () => {
  it("a dona da loja opera (mesmo sem papel de membro)", async () => {
    expect(await escopo({ dono: ATOR })).toBe("operator");
  });

  it.each(["owner", "admin", "manager", "reception"])("o membro %s opera", async (papel) => {
    expect(await escopo({ papel })).toBe("operator");
  });

  it("o profissional só na PRÓPRIA agenda, e ativo", async () => {
    const proprio = { id: PROF, user_id: ATOR, active: true };
    expect(await escopo({ papel: "professional", profissional: proprio })).toBe("professional");
    // a agenda de outro profissional (o cadastro pedido é de outra pessoa)
    expect(
      await escopo({
        papel: "professional",
        profissional: { id: PROF, user_id: "outra-pessoa", active: true },
      }),
    ).toBeNull();
    // o próprio cadastro, mas inativo
    expect(
      await escopo({ papel: "professional", profissional: { ...proprio, active: false } }),
    ).toBeNull();
    // o profissional pedido não existe NA loja
    expect(await escopo({ papel: "professional", profissional: null })).toBeNull();
  });

  it("quem não é da loja (sem papel e sem ser a dona) não tem direito, nem com cadastro de profissional", async () => {
    expect(await escopo({})).toBeNull();
    expect(await escopo({ profissional: { id: PROF, user_id: ATOR, active: true } })).toBeNull();
  });

  it("papel desconhecido ou sem poder de agenda não opera", async () => {
    expect(await escopo({ papel: "viewer" })).toBeNull();
    expect(await escopo({ papel: "member" })).toBeNull();
  });

  it("falha de leitura é erro, nunca 'sem direito' nem liberação", async () => {
    for (const erro of ["shops", "shop_members", "professionals"] as const)
      await expect(escopo({ dono: ATOR, erro })).rejects.toThrow(`falha em ${erro}`);
  });

  it("a lista de papéis que operam é a do SQL (lock_appointment_actor_scope)", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124002100_brizu_super_admin_exige_aal2.sql",
      "utf8",
    );
    expect(sql).toContain("v_member_role in ('owner', 'admin', 'manager', 'reception')");
    expect(sql).toContain("v_member_role = 'professional'");
    const ts = readFileSync("src/lib/agenda/escopo-do-ator.server.ts", "utf8");
    expect(ts).toContain('["owner", "admin", "manager", "reception"]');
    expect(ts).toContain('papel === "professional"');
  });
});
