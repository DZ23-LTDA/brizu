import type { SupabaseClient } from "@supabase/supabase-js";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PAPEIS } from "@/lib/plataforma/papeis";
import { makeSupabaseMock } from "../setup/supabase-mock";

/**
 * R64 V6 (migração 20261124003380): corrigir, conceder e retirar papéis passam por UMA chamada ao banco,
 * que troca tudo ou nada. Antes o servidor apagava todos os papéis e depois gravava os novos, sem ler o
 * erro: um nome errado deixava a conta sem papel e a tela dizia que corrigiu. O que a função do banco
 * garante (transação, último super_admin, auditoria) está em tests/sql/papeis-pela-plataforma.sql.
 */
const CONTA = "33333333-3333-4333-8333-333333333333";
const estado = vi.hoisted(() => ({ admin: null as unknown }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  // ATAQUE: o primeiro IP é o que a pessoa escreveu; o último, o que o proxy viu
  getRequest: () =>
    new Request("https://exemplo.invalid", {
      headers: {
        "x-forwarded-for": "198.51.100.77, 192.0.2.7",
        "x-real-ip": "198.51.100.77",
        "user-agent": "navegador-de-teste",
      },
    }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => undefined,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

const { platformRecoveryFixRoles } = await import("@/lib/plataforma/platform-ops.functions");
const { platformBanUser, platformSetUserRole } =
  await import("@/lib/plataforma/platform-users.functions");

type Linha = Record<string, unknown>;
const ANTES = [
  { user_id: CONTA, role: "owner" },
  { user_id: CONTA, role: "customer" },
];
let sb: ReturnType<typeof makeSupabaseMock>;
let pedidos: Linha[];
let resposta: { data: unknown; error: { message: string } | null };

beforeEach(() => {
  pedidos = [];
  resposta = {
    data: { ok: true, antes: ["customer", "owner"], depois: ["manager", "owner"] },
    error: null,
  };
  sb = makeSupabaseMock(
    { user_roles: ANTES.map((l) => ({ ...l })), platform_audit_log: [] },
    { gravar: true },
  );
  const rpc = async (nome: string, args: Linha) => {
    expect(nome).toBe("brizu_plataforma_mudar_papeis");
    pedidos.push(args);
    return resposta;
  };
  estado.admin = Object.assign(sb, { rpc });
});

const chamar = (fn: unknown, data: Linha) =>
  (fn as (a: unknown) => Promise<Linha>)({
    data,
    context: { userId: "admin-1", supabase: {}, claims: { email: "admin@teste.invalid" } },
  });
const papeisGravados = async () =>
  (await (estado.admin as SupabaseClient).from("user_roles").select("*")).data;
const nadaMudou = async () => {
  expect(await papeisGravados()).toEqual(ANTES);
  expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
};

describe("lista fechada de papéis", () => {
  it("é exatamente o tipo app_role das migrações", () => {
    const sql = readdirSync("supabase/migrations")
      .sort()
      .map((f) => readFileSync(`supabase/migrations/${f}`, "utf8"))
      .join("\n");
    const criado = /CREATE TYPE public\.app_role AS ENUM \(([^)]*)\)/.exec(sql)?.[1] ?? "";
    const noBanco = [...criado.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(noBanco.length).toBeGreaterThan(0);
    expect(sql).not.toMatch(/ALTER TYPE public\.app_role/);
    expect([...PAPEIS].sort()).toEqual(noBanco.sort());
  });
});

describe("corrigir funções (platformRecoveryFixRoles)", () => {
  it.each([
    ["papel que não existe", ["owner", "professional"]],
    ["uma letra errada", ["ownr"]],
    ["lista vazia", []],
  ])("ATAQUE: %s — recusado sem tocar em nenhum papel", async (_caso, roles) => {
    await expect(chamar(platformRecoveryFixRoles, { user_id: CONTA, roles })).rejects.toThrow();
    expect(pedidos).toEqual([]);
    await nadaMudou();
  });

  it("troca numa chamada só, com quem pediu e de onde; devolve o que o banco confirmou", async () => {
    await expect(
      chamar(platformRecoveryFixRoles, { user_id: CONTA, roles: ["owner", "manager"] }),
    ).resolves.toEqual({ ok: true, roles: ["manager", "owner"] });
    expect(pedidos).toEqual([
      {
        _ator: "admin-1",
        _ator_email: "admin@teste.invalid",
        _conta: CONTA,
        _modo: "trocar",
        _papeis: ["owner", "manager"],
        _ip: "192.0.2.7",
        _navegador: "navegador-de-teste",
      },
    ]);
    await nadaMudou();
  });
});

describe("bloquear quem administra a plataforma", () => {
  const bloquear = async (papeis: string[], erros = {}, viraSuperAdmin = false, ate?: string) => {
    const updateUserById = vi.fn(async (_id: string, _mudanca: { ban_duration: string }) => {
      if (viraSuperAdmin) {
        await (estado.admin as SupabaseClient)
          .from("user_roles")
          .upsert({ user_id: CONTA, role: "super_admin" }, { onConflict: "user_id,role" });
      }
      return { error: null };
    });
    estado.admin = Object.assign(
      makeSupabaseMock(
        {
          user_roles: papeis.map((role) => ({ user_id: CONTA, role })),
          platform_audit_log: [],
        },
        {
          gravar: true,
          erros,
          rpc: { brizu_encerrar_sessoes: () => ({ data: true, error: null }) },
        },
      ),
      {
        auth: {
          admin: {
            updateUserById,
            getUserById: async () => ({ data: { user: { banned_until: ate } }, error: null }),
          },
        },
      },
    );
    const r = await chamar(platformBanUser, { user_id: CONTA }).then(
      () => "bloqueada",
      (e: Error) => e.message,
    );
    return { r, chamadas: updateUserById.mock.calls.map(([, m]) => m.ban_duration) };
  };

  it("ATAQUE: super_admin não é bloqueado; a função sai antes, pela troca protegida", async () => {
    const { r, chamadas } = await bloquear(["user", "super_admin"]);
    expect(r).toContain("NÃO foi bloqueada. Retire antes a função");
    expect(chamadas).toEqual([]);
  });

  it("sem conseguir conferir a função, não bloqueia; as outras contas são bloqueadas", async () => {
    const falha = await bloquear(["owner"], { "user_roles.select": { message: "caiu" } });
    expect(falha).toEqual({
      r: expect.stringContaining("Não foi possível conferir"),
      chamadas: [],
    });
    expect(await bloquear(["owner"])).toEqual({ r: "bloqueada", chamadas: ["87600h"] });
  });

  it("ATAQUE: a conta virou super_admin durante o bloqueio — o bloqueio é desfeito", async () => {
    const { r, chamadas } = await bloquear(["owner"], {}, true);
    expect(r).toContain("NÃO foi bloqueada");
    expect(chamadas).toEqual(["87600h", "none"]);
  });

  it("ATAQUE: desfazer não solta quem já estava bloqueado antes", async () => {
    const ate = new Date(Date.now() + 3_600_000).toISOString();
    const { chamadas } = await bloquear(["owner"], {}, true, ate);
    expect(chamadas[1]).toMatch(/^3[56]\d\ds$/);
  });
});

describe("conceder e retirar (platformSetUserRole)", () => {
  it.each([
    [true, "conceder"],
    [false, "retirar"],
  ])("grant=%s vira '%s' na mesma função do banco, com o motivo", async (grant, modo) => {
    await expect(
      chamar(platformSetUserRole, { user_id: CONTA, role: "manager", grant, reason: "pedido" }),
    ).resolves.toEqual({ ok: true, roles: ["manager", "owner"] });
    expect(pedidos).toEqual([
      expect.objectContaining({ _modo: modo, _papeis: ["manager"], _motivo: "pedido" }),
    ]);
    await nadaMudou();
  });

  it("papel que não existe no banco é recusado antes da chamada", async () => {
    await expect(
      chamar(platformSetUserRole, { user_id: CONTA, role: "professional", grant: true }),
    ).rejects.toThrow();
    expect(pedidos).toEqual([]);
  });
});

describe("o banco recusou ou não confirmou: nunca responde ok", () => {
  it.each([
    ["ultimo_super_admin", /única conta de Super Admin.*Nada mudou.*outra conta/],
    ["papeis_sem_mudanca", /Nada mudou: a conta já estava assim/],
    ["conta_inexistente", /Não existe conta com este ID/],
    ["forbidden", /não tem mais a função Super Admin/],
    ["papel_invalido", /não existe\. Nada mudou/],
  ])("%s", async (message, texto) => {
    resposta = { data: null, error: { message } };
    await expect(
      chamar(platformRecoveryFixRoles, { user_id: CONTA, roles: ["owner"] }),
    ).rejects.toThrow(texto);
    await expect(
      chamar(platformSetUserRole, { user_id: CONTA, role: "owner", grant: false }),
    ).rejects.toThrow(texto);
  });

  it.each([
    ["queda no meio", { data: null, error: { message: "fetch failed" } }],
    ["resposta sem confirmação", { data: null, error: null }],
  ])("%s: pede para conferir, sem afirmar que nada mudou", async (_caso, r) => {
    resposta = r;
    const erro = await chamar(platformRecoveryFixRoles, { user_id: CONTA, roles: ["owner"] }).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(erro).toMatch(/Não foi possível confirmar/);
    expect(erro).not.toMatch(/Nada mudou/);
  });
});
