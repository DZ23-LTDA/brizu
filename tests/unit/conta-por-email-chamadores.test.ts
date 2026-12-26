import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * "Esse e-mail já tem conta?" numa leitura (R63 lote 2, B). Antes os chamadores varriam o Auth com
 * listUsers e liam só a primeira página (200 a 1.000 contas): a conta 1.200 era tratada como
 * inexistente. Aqui: a leitura única acha a conta 1.200, erro de leitura PARA a operação, e a
 * autorização vem ANTES da pergunta (ninguém de fora recebe a diferença existe / não existe).
 */
const banco = vi.hoisted(() => ({
  // contas do Auth (1.500), a única fonte da função do banco no teste
  contas: [] as Array<{ id: string; email: string }>,
  rpcs: [] as string[],
  erroNaConta: false,
  donaDaLoja: true,
  superAdmin: true,
  convites: [] as string[],
  criadas: [] as string[],
  escritas: [] as string[],
  tokenValido: true,
  tentativas: 0,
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
// o limite do resgate (10 por hora por convite): o contador é por chave, como no banco
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (_chave: string, limite: number) => {
    banco.tentativas++;
    return { allowed: banco.tentativas <= limite, count: banco.tentativas, retryAfter: 60 };
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/plataforma/platform-audit.server", () => ({ logPlatformAudit: vi.fn() }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!banco.superAdmin) throw new Error("forbidden");
  },
}));

function tabela(nome: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "limit", "update", "delete", "upsert"]) {
    b[m] = () => b;
  }
  b.insert = () => {
    banco.escritas.push(`insert:${nome}`);
    return b;
  };
  b.maybeSingle = () =>
    Promise.resolve({
      data:
        nome === "shop_claim_invites" && banco.tokenValido
          ? { id: "i1", shop_id: "loja-1", status: "active", expires_at: "2099-01-01T00:00:00Z" }
          : nome === "shops"
            ? { id: LOJA, owner_id: "dona-anterior" }
            : null,
      error: null,
    });
  b.then = (ok: (r: unknown) => unknown) => ok({ data: null, error: null });
  return b;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (nome: string) => tabela(nome),
    rpc: (nome: string, args: Record<string, unknown>) => {
      banco.rpcs.push(nome);
      if (nome === "brizu_conta_por_email") {
        if (banco.erroNaConta) return Promise.resolve({ data: null, error: { message: "x" } });
        const e = String(args._email).trim().toLowerCase();
        const c = banco.contas.find((x) => x.email === e);
        return Promise.resolve({ data: c?.id ?? null, error: null });
      }
      if (nome === "redeem_shop_claim_invite") {
        return Promise.resolve({ data: [{ ok: true, shop_id: "loja-1" }], error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
    auth: {
      admin: {
        getUserById: (id: string) =>
          Promise.resolve({
            data: { user: { id, email_confirmed_at: "2026-01-01T00:00:00Z" } },
            error: null,
          }),
        inviteUserByEmail: (email: string) => {
          banco.convites.push(email);
          return Promise.resolve({
            data: { user: { id: `novo-${banco.convites.length}` } },
            error: null,
          });
        },
        createUser: (a: { email: string }) => {
          banco.criadas.push(a.email);
          return Promise.resolve({ data: { user: { id: "criada-1" } }, error: null });
        },
        deleteUser: () => Promise.resolve({ data: null, error: null }),
        listUsers: () => {
          throw new Error("ninguém pode varrer o Auth com listUsers");
        },
      },
    },
  },
}));

const { contaPorEmail } = await import("@/lib/conta/conta-por-email.server");
const { inviteShopMember } = await import("@/lib/loja/shop-access.functions");
const { redeemShopClaimInvite } = await import("@/lib/loja/shop-claim.functions");
const { platformRecoveryRecreateOwner } = await import("@/lib/plataforma/platform-ops.functions");

type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const LOJA = "11111111-2222-4333-8444-555555555555";
const dono = {
  userId: "dono-1",
  supabase: {
    rpc: (nome: string) =>
      Promise.resolve({
        data: nome === "is_shop_primary_owner" ? banco.donaDaLoja : null,
        error: null,
      }),
  },
};

beforeEach(() => {
  banco.contas = Array.from({ length: 1500 }, (_, i) => ({
    id: `conta-${i + 1}`,
    email: `pessoa${i + 1}@exemplo.com`,
  }));
  banco.rpcs = [];
  banco.erroNaConta = false;
  banco.donaDaLoja = true;
  banco.superAdmin = true;
  banco.convites = [];
  banco.criadas = [];
  banco.escritas = [];
  banco.tokenValido = true;
  banco.tentativas = 0;
});

describe("contaPorEmail", () => {
  it("acha a conta 1.200 de 1.500 (o listUsers da primeira página não achava) e normaliza o e-mail", async () => {
    const db = (await import("@/integrations/supabase/client.server")).supabaseAdmin as never;
    expect(await contaPorEmail(db, "  Pessoa1200@Exemplo.com ")).toBe("conta-1200");
    expect(await contaPorEmail(db, "ninguem@exemplo.com")).toBeNull();
  });

  it("erro de leitura lança: nunca vira 'não existe'", async () => {
    banco.erroNaConta = true;
    const db = (await import("@/integrations/supabase/client.server")).supabaseAdmin as never;
    await expect(contaPorEmail(db, "pessoa1@exemplo.com")).rejects.toThrow(
      "Não foi possível conferir a conta.",
    );
  });
});

describe("acesso à loja (inviteShopMember)", () => {
  const convidar = (email: string) =>
    (inviteShopMember as unknown as Fn)({
      data: { shopId: LOJA, email, role: "reception" },
      context: dono,
    });

  it("quem NÃO é a dona é recusado antes de qualquer pergunta sobre a conta", async () => {
    banco.donaDaLoja = false;
    await expect(convidar("pessoa1200@exemplo.com")).rejects.toThrow(/forbidden/);
    expect(banco.rpcs).not.toContain("brizu_conta_por_email");
    expect(banco.convites).toEqual([]);
  });

  it("conta existente (a 1.200): reaproveita, sem novo convite", async () => {
    const r = await convidar("pessoa1200@exemplo.com");
    expect(r.status).toBe("added");
    expect(banco.convites).toEqual([]);
  });

  it("e-mail sem conta: convida", async () => {
    const r = await convidar("nova@exemplo.com");
    expect(r.status).toBe("invited");
    expect(banco.convites).toEqual(["nova@exemplo.com"]);
  });

  it("erro ao conferir a conta: para, sem convidar nem dar acesso", async () => {
    banco.erroNaConta = true;
    await expect(convidar("pessoa1200@exemplo.com")).rejects.toThrow(
      "Não foi possível conferir a conta.",
    );
    expect(banco.convites).toEqual([]);
    expect(banco.escritas).toEqual([]);
  });
});

describe("reivindicação da loja (redeemShopClaimInvite)", () => {
  const resgatar = (email: string) =>
    (redeemShopClaimInvite as unknown as Fn)({
      data: { token: "t".repeat(20), email, password: "senha-bem-grande" },
      context: {},
    });

  it("convite inválido: nada é perguntado sobre a conta", async () => {
    banco.tokenValido = false;
    await expect(resgatar("pessoa1200@exemplo.com")).rejects.toThrow("invite_not_found");
    expect(banco.rpcs).not.toContain("brizu_conta_por_email");
    expect(banco.criadas).toEqual([]);
  });

  it("e-mail que já tem conta (a 1.200): pede para entrar, e NÃO cria nem troca senha", async () => {
    await expect(resgatar("pessoa1200@exemplo.com")).rejects.toThrow(
      "email_exists_sign_in_required",
    );
    expect(banco.criadas).toEqual([]);
  });

  it("e-mail novo: cria a conta e reivindica", async () => {
    const r = await resgatar("dona-nova@exemplo.com");
    expect(r.ok).toBe(true);
    expect(banco.criadas).toEqual(["dona-nova@exemplo.com"]);
  });

  it("sondar e-mails com um convite vazado: a 11ª tentativa da hora é recusada antes de perguntar", async () => {
    for (let i = 0; i < 10; i++) {
      await expect(resgatar(`pessoa${1200 + i}@exemplo.com`)).rejects.toThrow(
        "email_exists_sign_in_required",
      );
    }
    banco.rpcs = [];
    await expect(resgatar("pessoa1210@exemplo.com")).rejects.toThrow("rate_limit_exceeded");
    expect(banco.rpcs).not.toContain("brizu_conta_por_email");
  });

  it("erro ao conferir a conta: para, sem criar conta", async () => {
    banco.erroNaConta = true;
    await expect(resgatar("dona-nova@exemplo.com")).rejects.toThrow(
      "Não foi possível conferir a conta.",
    );
    expect(banco.criadas).toEqual([]);
  });
});

describe("recuperação do dono pela plataforma (platformRecoveryRecreateOwner)", () => {
  const recuperar = (email: string) =>
    (platformRecoveryRecreateOwner as unknown as Fn)({
      data: { shop_id: LOJA, email, name: "Dona Nova" },
      context: { userId: "admin-1", supabase: {} },
    });

  it("quem não é super admin é recusado antes de qualquer pergunta sobre a conta", async () => {
    banco.superAdmin = false;
    await expect(recuperar("pessoa1200@exemplo.com")).rejects.toThrow("forbidden");
    expect(banco.rpcs).not.toContain("brizu_conta_por_email");
  });

  it("conta existente (a 1.200): vira a dona, sem convite novo", async () => {
    const r = await recuperar("pessoa1200@exemplo.com");
    expect(r).toEqual({ ok: true, owner_id: "conta-1200", aviso: null });
    expect(banco.convites).toEqual([]);
  });

  it("e-mail sem conta: convida; erro de leitura: para sem convidar", async () => {
    const r = await recuperar("nova@exemplo.com");
    expect(String(r.owner_id)).toMatch(/^novo-/);
    banco.convites = [];
    banco.erroNaConta = true;
    await expect(recuperar("outra@exemplo.com")).rejects.toThrow(
      "Não foi possível conferir a conta.",
    );
    expect(banco.convites).toEqual([]);
  });
});
