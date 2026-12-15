import { beforeEach, describe, expect, it, vi } from "vitest";

// O beforeLoad REAL de /admin (route.tsx): decide com os papéis do contexto ativo, não com
// os de todas as lojas (decisão do orquestrador, 02/12/2026).

const mocks = vi.hoisted(() => ({
  papeisDaConta: [] as string[],
  membro: null as { role: string | null } | null,
  lojaDoMotor: true,
  erroMembro: false,
  sessao: { user: { id: "u1" } } as null | { user: { id: string } },
}));

vi.mock("@/lib/plataforma/rbac.functions", () => ({
  getMyRoles: () => Promise.resolve({ roles: mocks.papeisDaConta }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: mocks.sessao } }) },
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        limit: () =>
          Promise.resolve(
            tabela === "shop_members"
              ? mocks.erroMembro
                ? { data: null, error: { message: "rede" } }
                : { data: mocks.membro ? [mocks.membro] : [], error: null }
              : { data: mocks.lojaDoMotor ? [{ id: "loja-b" }] : [], error: null },
          ),
      };
      return q;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/route");
type BeforeLoad = (ctx: { location: { pathname: string } }) => Promise<unknown>;
const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad;

/** Para onde o beforeLoad mandou (ou "passa" se não redirecionou). */
async function destino(pathname: string): Promise<string> {
  try {
    await beforeLoad({ location: { pathname } });
    return "passa";
  } catch (e) {
    const r = e as { options?: { to?: string }; to?: string; href?: string };
    const to = r.options?.to ?? r.to ?? r.href;
    if (!to) throw e;
    return `->${to}`;
  }
}

beforeEach(() => {
  mocks.papeisDaConta = [];
  mocks.membro = null;
  mocks.lojaDoMotor = true;
  mocks.erroMembro = false;
  mocks.sessao = { user: { id: "u1" } };
  window.localStorage.clear();
});

describe("beforeLoad de /admin com o contexto ativo", () => {
  it("admin na loja A e recepção na loja ativa B NÃO passa em /admin/servicos", async () => {
    mocks.papeisDaConta = ["admin", "reception"];
    mocks.membro = { role: "reception" };
    window.localStorage.setItem("dz23.active_context_key", "admin:reception:loja-b");
    expect(await destino("/admin/servicos")).toBe("->/admin");
    expect(await destino("/admin/configuracoes")).toBe("->/admin");
    // o que a recepção abre continua abrindo
    expect(await destino("/admin/clientes")).toBe("passa");
    expect(await destino("/admin/hoje")).toBe("passa");
  });

  it("o mesmo usuário com a loja A (admin) ativa abre /admin/servicos", async () => {
    mocks.papeisDaConta = ["admin", "reception"];
    mocks.membro = { role: "admin" };
    window.localStorage.setItem("dz23.active_context_key", "admin:admin:loja-a");
    expect(await destino("/admin/servicos")).toBe("passa");
  });

  it("chave forjada (owner na chave, recepção no banco) vai escolher o contexto", async () => {
    mocks.papeisDaConta = ["admin", "reception"];
    mocks.membro = { role: "reception" };
    window.localStorage.setItem("dz23.active_context_key", "admin:owner:loja-b");
    expect(await destino("/admin/servicos")).toBe("->/escolher-contexto");
  });

  it("recepção na loja ativa perde /admin/whatsapp e /admin/mensagens", async () => {
    mocks.papeisDaConta = ["reception"];
    mocks.membro = { role: "reception" };
    window.localStorage.setItem("dz23.active_context_key", "admin:reception:loja-b");
    expect(await destino("/admin/whatsapp")).toBe("->/admin");
    expect(await destino("/admin/mensagens")).toBe("->/admin");
    expect(await destino("/admin/preferencias")).toBe("passa");
    expect(await destino("/admin/checkin-qr/ag-1")).toBe("passa");
  });

  it("sem contexto de admin, quem não é da equipe vai para o mesmo destino de antes (/app)", async () => {
    mocks.papeisDaConta = ["client"];
    expect(await destino("/admin/servicos")).toBe("->/app");
  });

  it("admin da conta SEM chave de contexto não é liberado pelos papéis globais: escolhe o contexto", async () => {
    mocks.papeisDaConta = ["admin"];
    expect(await destino("/admin/servicos")).toBe("->/escolher-contexto");
    expect(await destino("/admin/configuracoes")).toBe("->/admin");
  });

  it("erro ao ler o contexto é fechado: admin da conta não passa pelos papéis globais", async () => {
    mocks.papeisDaConta = ["admin", "reception"];
    mocks.erroMembro = true;
    window.localStorage.setItem("dz23.active_context_key", "admin:reception:loja-b");
    expect(await destino("/admin/servicos")).toBe("->/escolher-contexto");
    mocks.papeisDaConta = ["reception"];
    expect(await destino("/admin/servicos")).toBe("->/admin");
  });

  it("super_admin sem vínculo com a loja passa, como no gate do layout (contexto nulo)", async () => {
    mocks.papeisDaConta = ["super_admin"];
    expect(await destino("/admin/servicos")).toBe("passa");
    window.localStorage.setItem("dz23.active_context_key", "admin:owner:loja-x");
    mocks.membro = null;
    expect(await destino("/admin/servicos")).toBe("passa");
  });

  it("sem sessão pronta, não decide (o gate do layout decide)", async () => {
    mocks.sessao = null;
    expect(await destino("/admin/servicos")).toBe("passa");
  });
});
