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
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!estado.superAdmin) throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/infra/logger", () => ({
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
  await import("@/lib/plataforma/pre-registration.server");

type Fn = (a: { data: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const CADASTRO = "11111111-1111-4111-8111-111111111111";
const chamar = (data: Record<string, unknown>) =>
  (issuePreRegistrationInvite as unknown as Fn)({
    data: { id: CADASTRO, expires_days: 30, versao_esperada: 3, ...data },
    context: { userId: "admin-1", supabase: {}, claims: { aal: estado.aal } },
  });
const emitir = (status_esperado = "READY_FOR_INVITE") => chamar({ status_esperado });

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
  it("emite pela função do banco, só com o hash do token, com o status esperado, e devolve o token", async () => {
    estado.resposta = { ok: true, invite_id: "c1", revogados: 1, forcada: false };
    const r = await emitir();
    expect(estado.rpcs).toHaveLength(1);
    const { nome, args } = estado.rpcs[0]!;
    expect(nome).toBe("brizu_emitir_convite_pre_cadastro");
    expect(args._pre_registration_id).toBe(CADASTRO);
    expect(args._emitido_por).toBe("admin-1");
    expect(String(args._token_hash)).toMatch(/^[0-9a-f]{64}$/);
    // o status que a tela viu vai ao banco, que confere com a linha travada
    // (migração 20261124002080); sem forçar, sem motivo
    expect(args._status_esperado).toBe("READY_FOR_INVITE");
    // e a versão do convite que ela viu (pega a rotação de INVITED, que não
    // muda o status)
    expect(args._versao_esperada).toBe(3);
    expect(args._forcar).toBe(false);
    expect(args._motivo).toBe("");
    // o token em claro volta para a tela e NÃO vai ao banco
    expect(typeof r.token).toBe("string");
    expect(JSON.stringify(args)).not.toContain(String(r.token));
    expect(r.claim_url).toBe(`/ativar/${r.token}`);
    expect(r.forcada).toBe(false);
    // o servidor não lê nem escreve direto nas tabelas: o banco decide tudo
    expect(estado.leituras).toEqual([]);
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

  it("a tela viu INVITED e confirmou: rotação pela função do banco (recupera resposta perdida)", async () => {
    estado.resposta = { ok: true, invite_id: "c2", revogados: 1, forcada: false };
    const r = await emitir("INVITED");
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_emitir_convite_pre_cadastro"]);
    expect(estado.rpcs[0]!.args._status_esperado).toBe("INVITED");
    expect(typeof r.token).toBe("string");
  });

  it.each([
    ["invite_state_changed", "invite_state_changed"],
    ["invite_already_opened", "invite_already_opened"],
    ["invite_claim_in_progress", "invite_claim_in_progress"],
    ["motivo_obrigatorio", "motivo_obrigatorio"],
    ["forcar_inaplicavel", "forcar_inaplicavel"],
    ["pre_registration_not_ready", "pre_registration_not_ready"],
    ["pre_registration_not_found", "pre_registration_not_found"],
  ])("recusa do banco (%s): o código chega à tela, sem detalhe do banco", async (erro, codigo) => {
    estado.erro = { message: erro, code: "P0001" };
    await expect(emitir("INVITED")).rejects.toThrow(codigo);
  });

  it("sem status esperado (ou fora da lista): recusado antes de chamar a função", async () => {
    await expect(chamar({})).rejects.toThrow();
    await expect(chamar({ status_esperado: "CLAIM_STARTED" })).rejects.toThrow();
    // sem versão, ou versão inválida
    await expect(
      chamar({ status_esperado: "INVITED", versao_esperada: undefined }),
    ).rejects.toThrow();
    await expect(chamar({ status_esperado: "INVITED", versao_esperada: -1 })).rejects.toThrow();
    await expect(chamar({ status_esperado: "INVITED", versao_esperada: 1.5 })).rejects.toThrow();
    expect(estado.rpcs).toEqual([]);
  });

  it("forçar sem motivo, ou com motivo curto: motivo_obrigatorio, sem chamar a função", async () => {
    await expect(chamar({ status_esperado: "LINK_OPENED", forcar: true })).rejects.toThrow(
      "motivo_obrigatorio",
    );
    await expect(
      chamar({ status_esperado: "LINK_OPENED", forcar: true, motivo: "  oi  " }),
    ).rejects.toThrow("motivo_obrigatorio");
    // longo demais (chamada direta, sem o limite da tela): o mesmo código
    await expect(
      chamar({ status_esperado: "LINK_OPENED", forcar: true, motivo: "x".repeat(501) }),
    ).rejects.toThrow("motivo_obrigatorio");
    expect(estado.rpcs).toEqual([]);
  });

  it("reemissão forçada com motivo: vai ao banco aparada e volta marcada como forçada", async () => {
    estado.resposta = { ok: true, invite_id: "c4", revogados: 1, forcada: true };
    const r = await chamar({
      status_esperado: "LINK_OPENED",
      forcar: true,
      motivo: "  O dono perdeu o link  ",
    });
    const { args } = estado.rpcs[0]!;
    expect(args._status_esperado).toBe("LINK_OPENED");
    expect(args._forcar).toBe(true);
    expect(args._motivo).toBe("O dono perdeu o link");
    expect(r.forcada).toBe(true);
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
    // "forbidden" de infraestrutura não vira "sem permissão" (só o código exato)
    expect(mensagemDaEmissaoDeConvite("upstream forbidden by proxy")).toBe(
      "pre_registration_invite_failed",
    );
    expect(mensagemDaEmissaoDeConvite("invite_state_changed")).toBe("invite_state_changed");
    expect(mensagemDaEmissaoDeConvite("detalhe interno do banco")).toBe(
      "pre_registration_invite_failed",
    );
    expect(mensagemDaEmissaoDeConvite(undefined)).toBe("pre_registration_invite_failed");
  });
});
