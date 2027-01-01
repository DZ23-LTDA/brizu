import { beforeEach, describe, expect, it, vi } from "vitest";

// O beforeLoad REAL de /admin (route.tsx): decide com os papéis do contexto ativo, não com
// os de todas as lojas (decisão do orquestrador, 02/12/2026).

const mocks = vi.hoisted(() => ({
  papeisDaConta: [] as string[],
  membro: null as { role: string | null } | null,
  lojaDoMotor: true,
  erroMembro: false,
  sessao: { user: { id: "u1" } } as null | { user: { id: string } },
  avisos: [] as Array<{ texto: string; id?: string }>,
}));
// o aviso sai pelo @/lib/aviso (sob demanda); o sonner direto puxaria o pacote para a entrada
vi.mock("@/lib/aviso", () => ({
  toast: {
    info: (texto: string, opcoes?: { id?: string }) => mocks.avisos.push({ texto, id: opcoes?.id }),
    success: () => {},
    warning: () => {},
    error: () => {},
  },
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
type BeforeLoad = (ctx: { location: { pathname: string; searchStr: string } }) => Promise<unknown>;
const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad;

/** Para onde o beforeLoad mandou (ou "passa" se não redirecionou). */
async function destino(pathname: string, searchStr = "", comBusca = false): Promise<string> {
  try {
    await beforeLoad({ location: { pathname, searchStr } });
    return "passa";
  } catch (e) {
    const r = e as { options?: { to?: string; search?: object }; to?: string; href?: string };
    const to = r.options?.to ?? r.to ?? r.href;
    if (!to) throw e;
    return `->${to}${comBusca ? JSON.stringify(r.options?.search ?? {}) : ""}`;
  }
}

beforeEach(() => {
  mocks.papeisDaConta = [];
  mocks.membro = null;
  mocks.lojaDoMotor = true;
  mocks.erroMembro = false;
  mocks.sessao = { user: { id: "u1" } };
  mocks.avisos = [];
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

  it.each([
    ["/admin/caixa", "", '{"tela":"caixa"}'],
    [
      "/admin/configuracoes/recebimentos",
      "?stripe=return",
      '{"tela":"configuracoes/recebimentos?stripe=return"}',
    ],
    ["/admin", "", "{}"],
    // o que não cabe no formato não vai junto, mas a tela vai
    ["/admin/caixa", "?volta=%2F%2Fevil.invalid", '{"tela":"caixa"}'],
    [
      "/admin/agenda",
      "?dia=2026-12-28&atendimento=11111111-1111-4111-8111-111111111111",
      '{"tela":"agenda?dia=2026-12-28;atendimento=11111111-1111-4111-8111-111111111111"}',
    ],
  ])("equipe sem contexto: %s%s leva o destino para a escolha", async (tela, busca, esperado) => {
    mocks.papeisDaConta = ["owner"];
    expect(await destino(tela, busca, true)).toBe(`->/escolher-contexto${esperado}`);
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

// R59 item 15 (decisão do orquestrador, 24/12): Comissões e Relatórios são só da dona, e quem é
// recusado numa tela da dona lê por quê e a quem pedir, seja qual for o destino da recusa.
describe("beforeLoad de /admin: aviso de tela só da dona", () => {
  const AVISO =
    "Esta tela é só da dona do estabelecimento. Se você precisa do que está nela, peça a ela.";

  it.each([
    ["admin na loja ativa", "admin", "/admin/comissoes"],
    ["gerente na loja ativa", "manager", "/admin/relatorios"],
    ["recepção na loja ativa", "reception", "/admin/comissoes"],
    ["admin na loja ativa", "admin", "/admin/metas"],
    ["gerente na loja ativa", "manager", "/admin/metas"],
    ["recepção na loja ativa", "reception", "/admin/metas"],
  ])("%s em %s volta ao Início com o aviso", async (_caso, papel, rota) => {
    mocks.papeisDaConta = [papel];
    mocks.membro = { role: papel };
    window.localStorage.setItem("dz23.active_context_key", `admin:${papel}:loja-b`);
    expect(await destino(rota)).toBe("->/admin");
    expect(mocks.avisos).toEqual([{ texto: AVISO, id: "aviso-tela-so-da-dona" }]);
  });

  it("quem não é da equipe (cliente) vai para /app com o aviso", async () => {
    mocks.papeisDaConta = ["client"];
    expect(await destino("/admin/comissoes")).toBe("->/app");
    expect(mocks.avisos.map((a) => a.texto)).toEqual([AVISO]);
  });

  it("conta sem papel nenhum vai para o login com o aviso", async () => {
    mocks.papeisDaConta = [];
    expect(await destino("/admin/relatorios")).toBe("->/login");
    expect(mocks.avisos.map((a) => a.texto)).toEqual([AVISO]);
  });

  it("a dona abre Comissões, Metas e Relatórios, sem aviso", async () => {
    mocks.papeisDaConta = ["owner"];
    mocks.membro = { role: "owner" };
    window.localStorage.setItem("dz23.active_context_key", "admin:owner:loja-b");
    expect(await destino("/admin/comissoes")).toBe("passa");
    expect(await destino("/admin/metas")).toBe("passa");
    expect(await destino("/admin/relatorios")).toBe("passa");
    expect(mocks.avisos).toEqual([]);
  });

  it("recusa em tela que NÃO é da dona não avisa (o menu já não oferece)", async () => {
    mocks.papeisDaConta = ["reception"];
    mocks.membro = { role: "reception" };
    window.localStorage.setItem("dz23.active_context_key", "admin:reception:loja-b");
    expect(await destino("/admin/servicos")).toBe("->/admin");
    expect(mocks.avisos).toEqual([]);
  });

  it("quem só vai escolher o contexto não é recusado e não recebe o aviso", async () => {
    mocks.papeisDaConta = ["admin"];
    expect(await destino("/admin/servicos")).toBe("->/escolher-contexto");
    expect(mocks.avisos).toEqual([]);
  });
});
