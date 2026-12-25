import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R64-A, commit 2. Os ataques:
 *  - papel super_admin para conta sem segundo fator (ela cadastraria o próprio TOTP só com a senha),
 *    pelas DUAS portas: mudar papel e "corrigir papéis" da recuperação (as duas passam por mudarPapeis);
 *  - entrar como outra pessoa sem deixar rastro quando a auditoria falha (o insert do Supabase não
 *    lança: devolve { error });
 *  - seguir usando o Brizu com a sessão aberta antes do banimento.
 */
const m = vi.hoisted(() => ({
  fatores: [] as Array<{ factor_type: string; status: string }>,
  erroFatores: null as { message: string } | null,
  erroAuditoria: null as { code: string } | null,
  erroSessoes: null as { code: string } | null,
  saiuTudo: true,
  passos: [] as string[],
  log: vi.fn(),
}));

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
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeader: () => undefined }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: m.log, info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/integrations/supabase/client.server", () => {
  const tabela = (nome: string) => {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = () => b;
    b.maybeSingle = async () => ({
      data: nome === "shops" ? { id: ALVO, name: "Loja", owner_id: ALVO } : null,
      error: null,
    });
    b.insert = (linha: { action?: string }) => {
      if (nome === "platform_audit_log") {
        m.passos.push(`auditar:${linha.action}`);
        return Promise.resolve({ error: m.erroAuditoria });
      }
      return Promise.resolve({ error: null });
    };
    return b;
  };
  return {
    supabaseAdmin: {
      from: tabela,
      rpc: async (nome: string) => {
        m.passos.push(`rpc:${nome}`);
        return nome === "brizu_encerrar_sessoes"
          ? { data: m.saiuTudo, error: m.erroSessoes }
          : { data: { ok: true, antes: [], depois: [] }, error: null };
      },
      auth: {
        admin: {
          getUserById: async () => ({ data: { user: { email: "alvo@exemplo.com" } }, error: null }),
          generateLink: async () => {
            m.passos.push("link");
            return { data: { properties: { action_link: "https://link" } }, error: null };
          },
          updateUserById: async (_id: string, a: { ban_duration: string }) => {
            m.passos.push(`ban:${a.ban_duration}`);
            return { error: null };
          },
          mfa: {
            listFactors: async () =>
              m.erroFatores
                ? { data: null, error: m.erroFatores }
                : { data: { factors: m.fatores }, error: null },
          },
        },
      },
    },
  };
});

const usuarios = await import("@/lib/plataforma/platform-users.functions");
const operacoes = await import("@/lib/plataforma/platform-ops.functions");
const lojas = await import("@/lib/plataforma/platform-shops.functions");

type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const ALVO = "11111111-2222-4333-8444-555555555555";
const context = {
  userId: "admin-1",
  claims: { aal: "aal2", email: "admin@exemplo.com" },
  supabase: { rpc: async () => ({ data: true, error: null }) },
};
const chamar = (fn: unknown, data: unknown) => (fn as Fn)({ data, context });

beforeEach(() => {
  m.fatores = [];
  m.erroFatores = null;
  m.erroAuditoria = null;
  m.erroSessoes = null;
  m.saiuTudo = true;
  m.passos = [];
  m.log.mockClear();
});

describe("papel super_admin só para conta com segundo fator", () => {
  const portas = [
    [
      "mudar papel",
      () =>
        chamar(usuarios.platformSetUserRole, { user_id: ALVO, role: "super_admin", grant: true }),
    ],
    [
      "corrigir papéis",
      () =>
        chamar(operacoes.platformRecoveryFixRoles, {
          user_id: ALVO,
          roles: ["user", "super_admin"],
        }),
    ],
  ] as const;

  it.each(portas)(
    "ataque por %s: sem fator, pendente ou só telefone, recusa e nada é gravado",
    async (_n, ir) => {
      for (const fatores of [
        [],
        [{ factor_type: "totp", status: "unverified" }],
        [{ factor_type: "phone", status: "verified" }],
      ]) {
        m.fatores = fatores;
        await expect(ir()).rejects.toThrow(/ainda não tem o segundo fator/);
      }
      expect(m.passos).toEqual([]);
    },
  );

  it.each(portas)("%s: sem conseguir conferir, recusa", async (_n, ir) => {
    m.erroFatores = { message: "fora" };
    await expect(ir()).rejects.toThrow(/Não foi possível conferir o segundo fator/);
    expect(m.passos).toEqual([]);
  });

  it.each(portas)("%s: com o fator verificado, concede", async (_n, ir) => {
    m.fatores = [{ factor_type: "totp", status: "verified" }];
    await ir();
    expect(m.passos).toEqual(["rpc:brizu_plataforma_mudar_papeis"]);
  });

  it("os outros papéis e a retirada não pedem o fator", async () => {
    await chamar(usuarios.platformSetUserRole, { user_id: ALVO, role: "owner", grant: true });
    await chamar(usuarios.platformSetUserRole, {
      user_id: ALVO,
      role: "super_admin",
      grant: false,
    });
    await chamar(operacoes.platformRecoveryFixRoles, { user_id: ALVO, roles: ["owner"] });
    expect(m.passos).toEqual(Array(3).fill("rpc:brizu_plataforma_mudar_papeis"));
  });
});

describe("dar acesso à conta de outra pessoa: o registro vem antes", () => {
  const acoes = [
    [
      "entrar como o usuário",
      () => chamar(usuarios.platformImpersonate, { user_id: ALVO, reason: "suporte" }),
    ],
    [
      "entrar como a dona",
      () => chamar(lojas.platformImpersonateShopOwner, { shop_id: ALVO, reason: "suporte" }),
    ],
    ["link de recuperação", () => chamar(usuarios.platformResetPassword, { user_id: ALVO })],
  ] as const;

  it.each(acoes)("%s: grava antes de gerar o link", async (_n, ir) => {
    await ir();
    expect(m.passos).toHaveLength(2);
    expect(m.passos[0]).toMatch(/^auditar:/);
    expect(m.passos[1]).toBe("link");
  });

  it.each(acoes)(
    "ataque, %s com a auditoria falhando: recusa, sem link, e a falha vai ao log",
    async (_n, ir) => {
      m.erroAuditoria = { code: "42501" };
      await expect(ir()).rejects.toThrow(/não foi feita|NÃO foi entregue/);
      expect(m.passos).not.toContain("link");
      expect(m.log).toHaveBeenCalledWith(
        "[platform-audit] registro não gravado",
        expect.objectContaining({ acao: expect.any(String) }),
      );
      // sem e-mail de ninguém no log
      expect(JSON.stringify(m.log.mock.calls)).not.toContain("@");
    },
  );
});

describe("banir derruba quem já estava dentro", () => {
  const banir = () => chamar(usuarios.platformBanUser, { user_id: ALVO, duration_hours: 1 });

  it("bloqueia e encerra as sessões na mesma ação", async () => {
    await banir();
    expect(m.passos).toEqual(["ban:1h", "auditar:user.banned", "rpc:brizu_encerrar_sessoes"]);
  });

  it.each([
    ["a rotina falhou", () => (m.erroSessoes = { code: "57014" })],
    ["as inscrições do Realtime ficaram", () => (m.saiuTudo = false)],
  ])("%s: avisa (e o bloqueio fica registrado)", async (_n, falhar) => {
    falhar();
    await expect(banir()).rejects.toThrow(/foi bloqueada, mas não foi possível encerrar/);
    expect(m.passos).toContain("auditar:user.banned");
    expect(m.passos.at(-1)).toBe("auditar:user.banned_sessions_left");
  });

  it("com a auditoria falhando, bloqueia mesmo assim e avisa que faltou o registro", async () => {
    m.erroAuditoria = { code: "42501" };
    await expect(banir()).resolves.toEqual({ ok: true, registrado: false });
    expect(m.passos).toEqual(["ban:1h", "auditar:user.banned", "rpc:brizu_encerrar_sessoes"]);
  });
});
