import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/*
 * R64 V7, V16 e V18: a plataforma lê e grava pelo servidor, só diz ok com o resultado conferido e
 * nunca mostra leitura que falhou como lista vazia. A sessão aqui é um cliente que não enxerga nada,
 * como a do super_admin nas tabelas sem política para ele.
 */
const LOJA = "11111111-1111-4111-8111-111111111111";
const ALVO = "33333333-3333-4333-8333-333333333333";

const estado = vi.hoisted(() => ({
  admin: null as unknown,
  auditoria: [] as unknown[],
  registra: true,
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
  assertSuperAdmin: async (c: { papel: string }) => {
    if (c.papel !== "super_admin") throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/lib/plataforma/platform-audit.server", () => ({
  logPlatformAudit: async (linha: unknown) => {
    if (estado.registra) estado.auditoria.push(linha);
    return estado.registra;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

const ops = await import("@/lib/plataforma/platform-ops.functions");
const centers = await import("@/lib/plataforma/platform-centers.functions");
const users = await import("@/lib/plataforma/platform-users.functions");
const { totaisDaPlataforma } = await import("@/lib/plataforma/leitura.server");

type Linha = Record<string, unknown>;
type Resposta = {
  ok: boolean;
  until: string;
  items: Linha[];
  sensitive: Linha[];
  banned_users: Linha[];
  suspicious_ips: Linha[];
  totals: Linha;
};
const semNada = () => makeSupabaseMock({ platform_audit_log: [], shops: [] }, { gravar: true });
const chamar = (fn: unknown, data: Linha = {}, papel = "super_admin") =>
  (fn as (a: unknown) => Promise<Resposta>)({
    data,
    context: { userId: "admin-1", supabase: semNada(), papel },
  });

let paginas: Linha[][];
function banco(tabelas: Record<string, Linha[]>, opcoes: OpcoesSupabaseMock = {}) {
  const sb = makeSupabaseMock(tabelas, { gravar: true, ...opcoes });
  estado.admin = Object.assign(sb, {
    auth: {
      admin: {
        listUsers: async ({ page }: { page: number }) =>
          paginas[page - 1] === undefined
            ? { data: { users: [] }, error: { message: "auth caiu" } }
            : { data: { users: paginas[page - 1] }, error: null },
      },
    },
  });
}
const ler = async (tabela: string) =>
  (await (estado.admin as SupabaseClient).from(tabela).select("*")).data as Linha[];
const loja = (extra: Linha = {}) => ({ id: LOJA, name: "Prova", ai_paused_until: null, ...extra });
const evento = (n: number, action: string) => ({
  id: `e${n}`,
  action,
  actor_id: "admin-1",
  actor_email: null,
  target_user_id: ALVO,
  target_shop_id: null,
  reason: null,
  metadata: {},
  ip_address: null,
  user_agent: null,
  created_at: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(),
});

beforeEach(() => {
  estado.auditoria = [];
  estado.registra = true;
  paginas = [[]];
});

describe("pausa de emergência da Sofia", () => {
  const pausar = (minutes: number, papel?: string) =>
    chamar(ops.platformSofiaSetPause, { shop_id: LOJA, minutes }, papel);

  it("diz até quando, com o horário que o banco gravou", async () => {
    banco({ shops: [loja()] });
    const r = await pausar(60);
    expect(r.ok).toBe(true);
    expect((await ler("shops"))[0].ai_paused_until).toBe(r.until);
    expect(new Date(r.until).getTime()).toBeGreaterThan(Date.now());
    expect(estado.auditoria).toHaveLength(1);
  });

  it.each([
    ["ATAQUE: o banco recusou", [loja()], { erros: { "shops.update": { message: "caiu" } } }],
    ["ATAQUE: nenhuma linha mudou", [], {}],
  ])("%s — nunca diz ok", async (_nome, shops, opcoes) => {
    banco({ shops }, opcoes);
    await expect(pausar(60)).rejects.toThrow(/NÃO foi pausada.*continua respondendo/);
    await expect(pausar(0)).rejects.toThrow(/NÃO foi retomada.*continua pausada/);
    expect(estado.auditoria).toEqual([]);
  });

  it("quem não é super_admin não chega ao banco", async () => {
    banco({ shops: [loja()] });
    await expect(pausar(60, "owner")).rejects.toThrow("Forbidden");
    expect((await ler("shops"))[0].ai_paused_until).toBeNull();
  });
});

describe("gravações só dizem ok com o resultado conferido", () => {
  it.each([
    ["o banco recusou", { erros: { "shop_secrets.upsert": { message: "caiu" } } }],
    ["nenhuma linha gravada", { vazios: ["shop_secrets.upsert"] }],
  ])("instruções da Sofia: %s", async (_nome, opcoes) => {
    banco({ shop_secrets: [] }, opcoes);
    await expect(
      chamar(ops.platformSofiaUpdatePrompt, { shop_id: LOJA, prompt: "oi" }),
    ).rejects.toThrow("NÃO foram salvas");
    expect(estado.auditoria).toEqual([]);
  });

  const FLAGS = () => ({
    feature_flags: [
      { shop_id: LOJA, flag_key: "antiga", enabled: true },
      { shop_id: LOJA, flag_key: "sofia", enabled: false },
      { shop_id: "outra", flag_key: "antiga", enabled: true },
    ],
  });
  const restaurar = () => chamar(ops.platformRecoveryResetFlags, { shop_id: LOJA });
  const daLoja = async () =>
    (await ler("feature_flags")).filter((f) => f.shop_id === LOJA).map((f) => f.flag_key);

  it("opções restauradas: ficam só as padrão, ligadas, e a de outra loja não muda", async () => {
    banco(FLAGS());
    await expect(restaurar()).resolves.toMatchObject({ ok: true });
    expect((await daLoja()).sort()).toEqual(
      ["campaigns", "finance", "loyalty", "marketplace", "sofia", "whatsapp"].sort(),
    );
    expect((await ler("feature_flags")).every((f) => f.enabled)).toBe(true);
    expect((await ler("feature_flags")).filter((f) => f.shop_id === "outra")).toHaveLength(1);
  });

  it("ATAQUE: gravar as padrão falhou — o estabelecimento não fica sem opção nenhuma", async () => {
    banco(FLAGS(), {
      erros: {
        "feature_flags.upsert": { message: "caiu" },
        "feature_flags.insert": { message: "caiu" },
      },
    });
    await expect(restaurar()).rejects.toThrow("Nada mudou");
    expect(await daLoja()).toEqual(["antiga", "sofia"]);
    expect(estado.auditoria).toEqual([]);
  });

  it("opções: apagar as outras falhou, e a mensagem diz o que ficou", async () => {
    banco(FLAGS(), { erros: { "feature_flags.delete": { message: "caiu" } } });
    await expect(restaurar()).rejects.toThrow("as outras continuam gravadas");
  });
});

describe("a auditoria e a segurança mostram o que aconteceu", () => {
  it("ATAQUE V7: a lista vem do servidor, não da sessão que não enxerga nada", async () => {
    banco({ platform_audit_log: [evento(1, "user.banned")] });
    const { items } = await chamar(users.platformListAudit, { limit: 20 });
    expect(items).toHaveLength(1);
    // a tela diz o que o suporte mudou a partir daqui
    expect(items[0]).toHaveProperty("metadata");
    await expect(chamar(users.platformListAudit, {}, "owner")).rejects.toThrow("Forbidden");
  });

  it("ATAQUE V16: banimento e entrada na conta aparecem, mesmo atrás de 400 eventos comuns", async () => {
    banco({
      platform_audit_log: [
        evento(1, "user.banned"),
        evento(2, "support.session_opened"),
        ...Array.from({ length: 400 }, (_, i) => evento(10 + i, "whatsapp.reset_status")),
      ],
    });
    const r = await chamar(ops.platformSecurityOverview);
    expect(r.sensitive.map((e: Linha) => e.action)).toEqual([
      "support.session_opened",
      "user.banned",
    ]);
    expect(r.totals).toMatchObject({ events: 402, sensitive: 2 });
    // só as colunas que a tela mostra: nada de motivo, metadados ou navegador da pessoa
    expect(Object.keys(r.sensitive[0]).sort()).toEqual(
      ["id", "action", "created_at", "actor_id", "actor_email", "ip_address"].sort(),
    );
  });

  it.each(["shop.support_open", "shop.billing_viewed", "support.change"])(
    "ATAQUE: 400 registros de %s não escondem o IP com muitas ações, nem viram suspeita",
    async (acao) => {
      const doIp = (n: number, action: string, ip_address: string) => ({
        ...evento(n, action),
        ip_address,
      });
      banco({
        platform_audit_log: [
          ...Array.from({ length: 12 }, (_, i) => doIp(i, "whatsapp.reset_status", "203.0.113.9")),
          ...Array.from({ length: 400 }, (_, i) => doIp(20 + i, acao, "203.0.113.5")),
        ],
      });
      const r = await chamar(ops.platformSecurityOverview);
      expect(r.suspicious_ips).toEqual([{ ip: "203.0.113.9", count: 12 }]);
      expect(r.totals.events).toBe(412);
    },
  );

  it("conta bloqueada além das 1.000 primeiras também aparece", async () => {
    banco({ platform_audit_log: [] });
    const banned_until = new Date(Date.now() + 3_600_000).toISOString();
    paginas = [
      Array.from({ length: 1000 }, (_, i) => ({ id: `u${i}` })),
      [{ id: "u1000", email: "b@teste.invalid", banned_until }],
    ];
    const r = await chamar(ops.platformSecurityOverview);
    expect(r.banned_users.map((u: Linha) => u.id)).toEqual(["u1000"]);
  });

  it("contas que não carregaram: erro, nunca 'nenhum bloqueado'", async () => {
    banco({ platform_audit_log: [] });
    paginas = [];
    await expect(chamar(ops.platformSecurityOverview)).rejects.toThrow("Não foi possível ler");
  });

  it("página de contas que se repete: erro, nunca uma leitura sem fim", async () => {
    banco({ platform_audit_log: [] });
    const cheia = (de: number) => Array.from({ length: 1000 }, (_, i) => ({ id: `u${de + i}` }));
    paginas = [cheia(0), cheia(1000), cheia(1000)];
    await expect(chamar(ops.platformSecurityOverview)).rejects.toThrow("veio repetida");
  });
});

describe("leitura que falha nunca vira vazio ou zero", () => {
  const TABELAS = {
    shops: [loja({ owner_id: ALVO })],
    sofia_threads: [],
    sofia_actions: [],
    whatsapp_conversations: [],
    whatsapp_message_logs: [],
    finance_entries: [],
    professionals: [],
    clients: [],
    appointments: [],
    platform_audit_log: [],
    profiles: [],
    user_roles: [],
    plan_entitlements: [],
  };
  const rpc = {
    brizu_uso_das_licencas: () => [],
    brizu_acessos_sem_o_suporte: () => [],
    brizu_plataforma_numeros_das_lojas: () => [],
    brizu_usuarios_da_plataforma: () => [{ id: ALVO, email: "a@teste.invalid", total: 1 }],
  };
  const CASOS: Array<[string, unknown, string[], Linha]> = [
    ["Sofia", ops.platformSofiaOverview, ["shops", "sofia_threads", "sofia_actions"], {}],
    [
      "WhatsApp",
      ops.platformWhatsAppOverview,
      ["shops", "whatsapp_conversations", "whatsapp_message_logs"],
      {},
    ],
    ["segurança", ops.platformSecurityOverview, ["platform_audit_log"], {}],
    ["empresas", centers.platformListShopsEnriched, ["shops"], {}],
    ["sucesso do cliente", centers.platformCustomerSuccess, ["shops", "appointments"], {}],
    ["licenças", centers.platformLicenseUsage, ["plan_entitlements"], {}],
    ["auditoria", users.platformListAudit, ["platform_audit_log"], {}],
    ["usuários", users.platformListUsers, ["user_roles", "shops"], {}],
  ];

  it.each(CASOS)("%s", async (_nome, fn, tabelas, data) => {
    paginas = [[{ id: ALVO, email: "a@teste.invalid" }]];
    banco(TABELAS, { rpc });
    await expect(chamar(fn, data)).resolves.toBeTruthy();
    for (const t of tabelas) {
      banco(TABELAS, { rpc, erros: { [`${t}.select`]: { message: "caiu" } } });
      await expect(chamar(fn, data), t).rejects.toThrow();
    }
  });

  it("último acesso: vale o da pessoa, não a entrada do suporte (item 1.165)", async () => {
    const doSuporte = "2026-12-20T10:00:00Z";
    const contas = () => [
      { id: ALVO, email: "a@teste.invalid", last_sign_in_at: doSuporte, total: 1 },
    ];
    const visto = async (daPessoa: string | null) => {
      banco(TABELAS, {
        rpc: {
          brizu_usuarios_da_plataforma: contas,
          brizu_acessos_sem_o_suporte: () => ({
            data: [{ user_id: ALVO, ultimo_acesso: daPessoa }],
            error: null,
          }),
        },
      });
      const { users: lista } = (await chamar(users.platformListUsers, {})) as unknown as {
        users: Array<{ last_sign_in_at: string | null }>;
      };
      return lista[0].last_sign_in_at;
    };
    expect(await visto("2026-11-01T10:00:00Z")).toBe("2026-11-01T10:00:00Z");
    // nunca entrou: a lista diz isso, em vez da hora em que o suporte entrou
    expect(await visto(null)).toBeNull();
    banco(TABELAS, {
      rpc: {
        brizu_usuarios_da_plataforma: contas,
        brizu_acessos_sem_o_suporte: () => ({ data: null, error: { message: "caiu" } }),
      },
    });
    await expect(chamar(users.platformListUsers, {})).rejects.toThrow("últimos acessos");
    // a própria busca falhou: erro na tela, não lista vazia
    banco(TABELAS, {
      rpc: {
        brizu_usuarios_da_plataforma: () => ({ data: null, error: { message: "caiu" } }),
      },
    });
    await expect(chamar(users.platformListUsers, {})).rejects.toThrow("as contas");
  });

  it("página além da última: lista vazia, mas o total continua o da busca", async () => {
    banco(TABELAS, {
      rpc: {
        brizu_usuarios_da_plataforma: (a: unknown) =>
          (a as { _deslocamento: number })._deslocamento === 0 ? [{ id: ALVO, total: 120 }] : [],
      },
    });
    await expect(chamar(users.platformListUsers, { page: 3 })).resolves.toEqual({
      users: [],
      total: 120,
    });
  });

  it("licenças: a contagem do banco falhou", async () => {
    const caiu = { data: null, error: { message: "caiu" } };
    banco(TABELAS, { rpc: { brizu_uso_das_licencas: () => caiu } });
    await expect(chamar(centers.platformLicenseUsage)).rejects.toThrow("caiu");
  });

  it("totais da Sofia da plataforma", async () => {
    banco({
      ...TABELAS,
      professionals: [
        { id: "p1", active: true },
        { id: "p2", active: false },
      ],
    });
    const admin = () => estado.admin as Parameters<typeof totaisDaPlataforma>[0];
    await expect(totaisDaPlataforma(admin())).resolves.toEqual({
      shops_total: 1,
      professionals_active: 1,
      users_total: 0,
    });
    banco(TABELAS, { erros: { "profiles.select": { message: "caiu" } } });
    await expect(totaisDaPlataforma(admin())).rejects.toThrow("Não foi possível ler as contas");
  });
});
