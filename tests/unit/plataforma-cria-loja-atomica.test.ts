import { beforeEach, describe, expect, it, vi } from "vitest";

// Criação de loja pela plataforma (migração 20261124002070): o servidor grava a
// intenção ANTES do convite (brizu_plataforma_iniciar_loja), convida SÓ se não
// há dono, e faz as escritas numa transação (brizu_plataforma_concluir_loja).
// Nenhuma escrita solta nas tabelas; repetir com a mesma chave não duplica.

const estado = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  convites: [] as string[],
  tabelas: [] as string[],
  inicio: { data: null as unknown, error: null as null | { message: string } },
  // respostas seguidas do início (a primeira sai primeiro); vazio = usa `inicio`
  inicios: [] as Array<{ data: unknown; error: null | { message: string } }>,
  fim: { data: null as unknown, error: null as null | { message: string } },
  convite: {
    data: { user: { id: "dono-convidado" } } as unknown,
    error: null as null | { message: string },
  },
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
  assertSuperAdmin: async () => undefined,
}));
vi.mock("@/lib/plataforma/platform-audit.server", () => ({
  logPlatformAudit: async () => undefined,
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (t: string) => {
      estado.tabelas.push(t);
      throw new Error(`escrita solta em ${t}`);
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.rpcs.push({ nome, args });
      if (nome !== "brizu_plataforma_iniciar_loja") return estado.fim;
      return estado.inicios.shift() ?? estado.inicio;
    },
    auth: {
      admin: {
        inviteUserByEmail: async (email: string) => {
          estado.convites.push(email);
          return estado.convite;
        },
      },
    },
  },
}));

const { platformCreateShopWizard, dadosDaCriacaoDeLoja, mensagemDaCriacaoDeLoja } =
  await import("@/lib/plataforma/platform-ops.functions");

type Fn = (a: { data: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const CHAVE = "11111111-1111-4111-8111-111111111111";
const pedido = {
  name: "Barbearia Prova",
  owner_name: "Dono Prova",
  owner_email: "Dono@Teste.Invalid",
  plan: "starter",
  plan_cycle: "monthly",
  trial_days: 7,
  flags: ["sofia", "finance", "sofia"],
  ramos: ["tattoo", "salao"],
  idempotency_key: CHAVE,
};
const criar = (extra: Record<string, unknown> = {}) =>
  (platformCreateShopWizard as unknown as Fn)({
    data: { ...pedido, ...extra },
    context: { userId: "admin-1", supabase: {} },
  });

beforeEach(() => {
  estado.rpcs = [];
  estado.convites = [];
  estado.tabelas = [];
  estado.inicios = [];
  estado.inicio = {
    data: { ok: true, status: "PENDENTE", owner_id: "dono-existente" },
    error: null,
  };
  estado.fim = {
    data: { ok: true, shop_id: "loja-1", slug: "barbearia-prova", owner_id: "dono-existente" },
    error: null,
  };
  estado.convite = { data: { user: { id: "dono-convidado" } }, error: null };
});

describe("platformCreateShopWizard (atômica e idempotente)", () => {
  it("dono com conta: intenção, sem convite, conclusão numa transação; nada de escrita solta", async () => {
    const r = await criar();
    expect(r).toEqual({
      ok: true,
      shop_id: "loja-1",
      slug: "barbearia-prova",
      owner_id: "dono-existente",
    });
    expect(estado.rpcs.map((x) => x.nome)).toEqual([
      "brizu_plataforma_iniciar_loja",
      "brizu_plataforma_concluir_loja",
    ]);
    expect(estado.rpcs[0]!.args._chave).toBe(CHAVE);
    expect(estado.rpcs[0]!.args._ator).toBe("admin-1");
    expect(estado.rpcs[1]!.args).toEqual({
      _chave: CHAVE,
      _ator: "admin-1",
      _dono: "dono-existente",
    });
    expect(estado.convites).toEqual([]);
    expect(estado.tabelas).toEqual([]);
  });

  it("sem conta: convida UMA vez, depois da intenção, e conclui com o dono convidado", async () => {
    estado.inicio = { data: { ok: true, status: "PENDENTE", owner_id: null }, error: null };
    await criar();
    expect(estado.convites).toEqual(["Dono@Teste.Invalid"]);
    expect(estado.rpcs[1]!.args._dono).toBe("dono-convidado");
  });

  it("chave já concluída (envio repetido): devolve a mesma loja, sem convite nem conclusão", async () => {
    estado.inicio = {
      data: {
        ok: true,
        status: "CONCLUIDA",
        shop_id: "loja-1",
        slug: "barbearia-prova",
        owner_id: "d",
      },
      error: null,
    };
    const r = await criar();
    expect(r.shop_id).toBe("loja-1");
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_plataforma_iniciar_loja"]);
    expect(estado.convites).toEqual([]);
  });

  it("convite falha: erro e nenhuma conclusão (a intenção fica para retomar)", async () => {
    estado.inicio = { data: { ok: true, status: "PENDENTE", owner_id: null }, error: null };
    estado.convite = { data: { user: null }, error: { message: "smtp" } };
    await expect(criar()).rejects.toThrow(/Falha ao convidar/);
    // qualquer erro do convite para aqui: a loja só nasce depois que o convite saiu
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_plataforma_iniciar_loja"]);
  });

  it("falha na conclusão: erro com texto, sem detalhe do banco e sem escrita solta", async () => {
    estado.fim = { data: null, error: { message: "erro interno do banco xyz" } };
    await expect(criar()).rejects.toThrow(/Tente de novo/);
    estado.fim = { data: { ok: false }, error: null };
    await expect(criar()).rejects.toThrow(/Tente de novo/);
    expect(estado.tabelas).toEqual([]);
  });

  it("conta NÃO verificada com o e-mail: recusa sem convite nem conclusão", async () => {
    estado.inicio = {
      data: { ok: false, status: "PENDENTE", error: "conta_nao_verificada" },
      error: null,
    };
    await expect(criar()).rejects.toThrow(/conta NÃO confirmada/);
    expect(estado.convites).toEqual([]);
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_plataforma_iniciar_loja"]);
  });

  it("conta convidada que ainda não aceitou: REENVIA o convite antes de concluir", async () => {
    estado.inicio = {
      data: { ok: true, status: "PENDENTE", owner_id: "dono-convidado", convite_pendente: true },
      error: null,
    };
    await criar();
    expect(estado.convites).toEqual(["Dono@Teste.Invalid"]);
    expect(estado.rpcs.map((x) => x.nome)).toEqual([
      "brizu_plataforma_iniciar_loja",
      "brizu_plataforma_concluir_loja",
    ]);
    expect(estado.rpcs[1]!.args._dono).toBe("dono-convidado");
  });

  it("reenvio do convite falha: não conclui (a loja não nasce sem o convite ter saído)", async () => {
    estado.inicio = {
      data: { ok: true, status: "PENDENTE", owner_id: "dono-convidado", convite_pendente: true },
      error: null,
    };
    estado.convite = { data: { user: null }, error: { message: "smtp" } };
    await expect(criar()).rejects.toThrow(/Falha ao convidar/);
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_plataforma_iniciar_loja"]);
  });

  it("reenvio que devolve OUTRA conta: recusa sem concluir", async () => {
    estado.inicio = {
      data: { ok: true, status: "PENDENTE", owner_id: "dono-do-banco", convite_pendente: true },
      error: null,
    };
    estado.convite = { data: { user: { id: "outra-conta" } }, error: null };
    await expect(criar()).rejects.toThrow(/não confere/);
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_plataforma_iniciar_loja"]);
  });

  it("envio já concluído cuja loja foi removida: avisa, sem criar outra", async () => {
    estado.inicio = {
      data: { ok: true, status: "CONCLUIDA", shop_id: null, slug: "x", owner_id: "d" },
      error: null,
    };
    await expect(criar()).rejects.toThrow(/foi removida/);
    expect(estado.rpcs.map((x) => x.nome)).toEqual(["brizu_plataforma_iniciar_loja"]);
  });

  it("a mesma chave com outros dados: texto próprio", async () => {
    estado.inicio = { data: null, error: { message: "idempotency_key_reused" } };
    await expect(criar()).rejects.toThrow(/já foi usado com outros dados/);
  });

  it("sem chave de idempotência: recusado pela validação", async () => {
    await expect(criar({ idempotency_key: undefined })).rejects.toThrow();
    expect(estado.rpcs).toEqual([]);
  });

  it.each([
    ["sem ramo", undefined],
    ["lista vazia", []],
    ["ramo que não existe", ["padaria"]],
  ])("ATAQUE: %s é recusado antes da intenção e do convite", async (_, ramos) => {
    await expect(criar({ ramos })).rejects.toThrow();
    expect(estado.rpcs).toEqual([]);
    expect(estado.convites).toEqual([]);
  });

  it("os ramos vão na ordem marcada (o primeiro é o principal), e a recusa do banco vira texto", async () => {
    await criar();
    expect(estado.rpcs[0]!.args._dados).toMatchObject({ ramos: ["tattoo", "salao"] });
    estado.inicio = { data: null, error: { message: "ramo_required" } };
    await expect(criar()).rejects.toThrow("Marque ao menos um ramo de atividade.");
  });

  it("dados da intenção: e-mail minúsculo, vazios como nulo, módulos sem repetição e em ordem", () => {
    const d = dadosDaCriacaoDeLoja({ ...pedido, ramos: ["tattoo"], city: "  ", owner_phone: "" });
    expect(d.owner_email).toBe("dono@teste.invalid");
    expect(d.city).toBeNull();
    expect(d.owner_phone).toBeNull();
    expect(d.flags).toEqual(["finance", "sofia"]);
    expect(d.slug_base).toBe("barbearia-prova");
    expect(d).not.toHaveProperty("idempotency_key");
  });

  it("mensagens: desconhecido vira genérico", () => {
    expect(mensagemDaCriacaoDeLoja("slug_unavailable")).toMatch(/slug/);
    expect(mensagemDaCriacaoDeLoja(null)).toMatch(/Tente de novo/);
  });
});
