import { beforeEach, describe, expect, it, vi } from "vitest";

// Convite do pré-cadastro (migração 20261124002050): o servidor NÃO revoga nem
// grava convite em passos soltos; manda tudo para brizu_emitir_convite_pre_cadastro,
// que faz numa transação. Falha na gravação: erro para a tela, e nenhuma
// escrita direta nas tabelas (o convite anterior fica como o banco deixou).

const estado = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  escritas: [] as Array<{ tabela: string; op: string }>,
  cadastro: { id: "", status: "READY_FOR_INVITE", readiness: "READY" } as Record<
    string,
    string
  > | null,
  convite: null as Record<string, unknown> | null,
  resposta: null as unknown,
  erro: null as null | { message: string; code?: string },
  superAdmin: true,
  leituras: [] as string[],
  erroConsulta: null as null | { message: string; code?: string },
  erroCadastro: null as null | { message: string; code?: string },
  aal: "aal2" as string | undefined,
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
vi.mock("@/lib/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!estado.superAdmin) throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/lib/rate-limit.server", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const consulta = (tabela: string) => {
    estado.leituras.push(tabela);
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () =>
        tabela === "pre_registration_claim_invites" && estado.erroConsulta
          ? { data: null, error: estado.erroConsulta }
          : tabela === "pre_registered_businesses" && estado.erroCadastro
            ? { data: null, error: estado.erroCadastro }
            : {
                data:
                  tabela === "pre_registration_claim_invites" ? estado.convite : estado.cadastro,
                error: null,
              },
      update: () => {
        estado.escritas.push({ tabela, op: "update" });
        return q;
      },
      insert: async () => {
        estado.escritas.push({ tabela, op: "insert" });
        return { error: null };
      },
    };
    return q;
  };
  return {
    supabaseAdmin: {
      from: consulta,
      rpc: async (nome: string, args: Record<string, unknown>) => {
        estado.rpcs.push({ nome, args });
        return { data: estado.resposta, error: estado.erro };
      },
    },
  };
});

const { issuePreRegistrationInvite, mensagemDaEmissaoDeConvite, inspectPreRegistrationToken } =
  await import("@/lib/pre-registration.server");

type Fn = (a: { data: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const CADASTRO = "11111111-1111-4111-8111-111111111111";
const emitir = () =>
  (issuePreRegistrationInvite as unknown as Fn)({
    data: { id: CADASTRO, expires_days: 30 },
    context: { userId: "admin-1", supabase: {}, claims: { aal: estado.aal } },
  });

beforeEach(() => {
  estado.rpcs = [];
  estado.escritas = [];
  estado.cadastro = { id: CADASTRO, status: "READY_FOR_INVITE", readiness: "READY" };
  estado.resposta = null;
  estado.erro = null;
  estado.superAdmin = true;
  estado.leituras = [];
  estado.erroConsulta = null;
  estado.erroCadastro = null;
  estado.aal = "aal2";
});

describe("issuePreRegistrationInvite (convite numa transação só)", () => {
  it("emite pela função do banco, só com o hash do token, e devolve o token", async () => {
    estado.resposta = { ok: true, invite_id: "c1", revogados: 1 };
    const r = await emitir();
    expect(estado.rpcs).toHaveLength(1);
    const { nome, args } = estado.rpcs[0]!;
    expect(nome).toBe("brizu_emitir_convite_pre_cadastro");
    expect(args._pre_registration_id).toBe(CADASTRO);
    expect(args._emitido_por).toBe("admin-1");
    expect(String(args._token_hash)).toMatch(/^[0-9a-f]{64}$/);
    // o token em claro volta para a tela e NÃO vai ao banco
    expect(typeof r.token).toBe("string");
    expect(JSON.stringify(args)).not.toContain(String(r.token));
    expect(r.claim_url).toBe(`/ativar/${r.token}`);
    // nenhuma escrita direta nas tabelas
    expect(estado.escritas).toEqual([]);
  });

  it("falha forçada na gravação do convite: erro e nenhuma revogação solta", async () => {
    estado.erro = {
      message: 'new row violates check constraint "token_hash_check"',
      code: "23514",
    };
    await expect(emitir()).rejects.toThrow("pre_registration_invite_failed");
    expect(estado.escritas).toEqual([]);
  });

  it("resposta sem ok não passa calada", async () => {
    estado.resposta = { ok: false };
    await expect(emitir()).rejects.toThrow("pre_registration_invite_failed");
    estado.resposta = null;
    await expect(emitir()).rejects.toThrow("pre_registration_invite_failed");
  });

  it("já convidado (INVITED): rotação pela função do banco (recupera resposta perdida)", async () => {
    estado.cadastro = { id: CADASTRO, status: "INVITED", readiness: "READY" };
    estado.resposta = { ok: true, invite_id: "c2", revogados: 1 };
    const r = await emitir();
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_emitir_convite_pre_cadastro"]);
    expect(typeof r.token).toBe("string");
  });

  it.each(["LINK_OPENED", "CLAIM_STARTED"])(
    "cadastro em %s (link já aberto): invite_already_opened, sem chamar a função",
    async (status) => {
      estado.cadastro = { id: CADASTRO, status, readiness: "READY" };
      await expect(emitir()).rejects.toThrow("invite_already_opened");
      expect(estado.rpcs).toEqual([]);
    },
  );

  it.each(["IMPORTED", "CLAIMED"])("cadastro em %s não chama a função", async (status) => {
    estado.cadastro = { id: CADASTRO, status, readiness: "READY" };
    await expect(emitir()).rejects.toThrow("pre_registration_not_ready");
    expect(estado.rpcs).toEqual([]);
  });

  it.each([["aal1"], [undefined]])(
    "super_admin sem o segundo fator (aal=%s): mfa_required, sem ler o cadastro nem chamar a função",
    async (aal) => {
      estado.aal = aal;
      await expect(emitir()).rejects.toThrow("mfa_required");
      expect(estado.rpcs).toEqual([]);
      expect(estado.leituras).toEqual([]);
    },
  );

  it("outra aba emitiu no meio (a tela viu READY_FOR_INVITE, está INVITED): invite_state_changed, sem rotacionar", async () => {
    estado.cadastro = { id: CADASTRO, status: "INVITED", readiness: "READY" };
    await expect(
      (issuePreRegistrationInvite as unknown as Fn)({
        data: { id: CADASTRO, status_esperado: "READY_FOR_INVITE" },
        context: { userId: "admin-1", supabase: {}, claims: { aal: "aal2" } },
      }),
    ).rejects.toThrow("invite_state_changed");
    expect(estado.rpcs).toEqual([]);
  });

  it("a tela viu INVITED e confirmou: a rotação segue", async () => {
    estado.cadastro = { id: CADASTRO, status: "INVITED", readiness: "READY" };
    estado.resposta = { ok: true, invite_id: "c3", revogados: 1 };
    await (issuePreRegistrationInvite as unknown as Fn)({
      data: { id: CADASTRO, status_esperado: "INVITED" },
      context: { userId: "admin-1", supabase: {}, claims: { aal: "aal2" } },
    });
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_emitir_convite_pre_cadastro"]);
  });

  it("falha na leitura do cadastro ao emitir: pre_registration_lookup_failed, sem chamar a função", async () => {
    estado.erroCadastro = { message: "timeout", code: "57014" };
    await expect(emitir()).rejects.toThrow("pre_registration_lookup_failed");
    expect(estado.rpcs).toEqual([]);
  });

  it("quem não é super_admin: recusado antes de ler o cadastro ou chamar a função", async () => {
    estado.superAdmin = false;
    await expect(emitir()).rejects.toThrow(/forbidden/i);
    expect(estado.rpcs).toEqual([]);
    expect(estado.leituras).toEqual([]);
  });

  describe("abertura do link (inspectPreRegistrationToken)", () => {
    const TOKEN_OK = "t".repeat(43);
    beforeEach(() => {
      estado.convite = {
        id: "c1",
        pre_registration_id: CADASTRO,
        status: "ACTIVE",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        opened_at: null,
      };
      estado.cadastro = { id: CADASTRO, status: "INVITED", readiness: "READY" };
    });

    it("convite JÁ aberto em cadastro READY_FOR_INVITE (legado): a função do banco decide e o link não abre", async () => {
      estado.convite = { ...estado.convite!, opened_at: new Date().toISOString() };
      estado.cadastro = { id: CADASTRO, status: "READY_FOR_INVITE", readiness: "READY" };
      estado.resposta = { ok: false, error: "invite_inactive" };
      expect(await inspectPreRegistrationToken(TOKEN_OK)).toEqual({
        ok: false,
        error: "invite_inactive",
      });
      expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_abrir_convite_pre_cadastro"]);
    });

    it("convite já aberto (LINK_OPENED): passa pela função do banco também", async () => {
      estado.convite = { ...estado.convite!, opened_at: new Date().toISOString() };
      estado.cadastro = { id: CADASTRO, status: "LINK_OPENED", readiness: "READY" };
      estado.resposta = { ok: true, status: "LINK_OPENED" };
      const r = (await inspectPreRegistrationToken(TOKEN_OK)) as { ok: boolean };
      expect(r.ok).toBe(true);
      expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_abrir_convite_pre_cadastro"]);
    });

    it("resposta inesperada da abertura: invite_open_failed (não 'convite inativo')", async () => {
      estado.resposta = { ok: false, error: "algo_novo" };
      expect(await inspectPreRegistrationToken(TOKEN_OK)).toEqual({
        ok: false,
        error: "invite_open_failed",
      });
    });

    it("marca a abertura pela função do banco (numa transação), sem escrita solta", async () => {
      estado.resposta = { ok: true, status: "LINK_OPENED" };
      const r = (await inspectPreRegistrationToken(TOKEN_OK)) as {
        ok: boolean;
        business?: { status: string };
      };
      expect(estado.rpcs).toEqual([
        { nome: "brizu_abrir_convite_pre_cadastro", args: { _invite_id: "c1" } },
      ]);
      expect(r.ok).toBe(true);
      expect(r.business?.status).toBe("LINK_OPENED");
      expect(estado.escritas).toEqual([]);
    });

    it("falha na consulta do convite: erro estruturado invite_lookup_failed (não exceção)", async () => {
      estado.erroConsulta = { message: "conexão caiu", code: "08006" };
      expect(await inspectPreRegistrationToken(TOKEN_OK)).toEqual({
        ok: false,
        error: "invite_lookup_failed",
      });
      expect(estado.rpcs).toEqual([]);
    });

    it("falha na consulta do cadastro do convite: pre_registration_lookup_failed (não 'não existe')", async () => {
      estado.erroCadastro = { message: "timeout", code: "57014" };
      expect(await inspectPreRegistrationToken(TOKEN_OK)).toEqual({
        ok: false,
        error: "pre_registration_lookup_failed",
      });
      expect(estado.rpcs).toEqual([]);
    });

    it("convite revogado no meio: o link não abre", async () => {
      estado.resposta = { ok: false, error: "invite_inactive" };
      expect(await inspectPreRegistrationToken(TOKEN_OK)).toEqual({
        ok: false,
        error: "invite_inactive",
      });
    });

    it("erro do banco na abertura não passa calado (erro estruturado, sem escrita solta)", async () => {
      estado.erro = { message: "falha" };
      expect(await inspectPreRegistrationToken(TOKEN_OK)).toEqual({
        ok: false,
        error: "invite_open_failed",
      });
      expect(estado.escritas).toEqual([]);
    });
  });

  it("códigos conhecidos passam; o resto vira genérico", () => {
    expect(mensagemDaEmissaoDeConvite("pre_registration_not_ready")).toBe(
      "pre_registration_not_ready",
    );
    expect(mensagemDaEmissaoDeConvite("pre_registration_not_found")).toBe(
      "pre_registration_not_found",
    );
    expect(mensagemDaEmissaoDeConvite("forbidden")).toBe("forbidden");
    expect(mensagemDaEmissaoDeConvite("detalhe interno do banco")).toBe(
      "pre_registration_invite_failed",
    );
    expect(mensagemDaEmissaoDeConvite(undefined)).toBe("pre_registration_invite_failed");
  });
});
