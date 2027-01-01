/**
 * R64 (migração 20261124003352): o telefone do estabelecimento sai um por vez, pelo servidor, com
 * limite por IP. Que a chave pública não o lê em lista é provado no banco, em
 * tests/sql/telefone-fora-das-listas.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Banco = ReturnType<typeof makeSupabaseMock>;
type Fn = { validar: (d: unknown) => unknown; executar: (a: { data: unknown }) => unknown };
const estado = vi.hoisted(() => ({
  publico: null as unknown,
  servidor: null as unknown,
  ip: "203.0.113.7",
  usados: new Map<string, number>(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const fn = { validar: (d: unknown) => d } as Fn;
    // chamável como no app e com as partes à mostra para o teste
    const chamavel = Object.assign(
      async (a: { data: unknown }) => fn.executar({ data: fn.validar(a.data) }),
      {
        protegida: false,
        middleware: (m: unknown[]) => ((chamavel.protegida = m.length > 0), chamavel),
        validator: (v: Fn["validar"]) => ((fn.validar = v), chamavel),
        handler: (h: Fn["executar"]) => ((fn.executar = h), chamavel),
      },
    );
    return chamavel;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    // o 1º salto é escrito por quem chama; o último, pelo nosso proxy
    new Request("http://localhost/", {
      headers: { "x-forwarded-for": `${Math.random()}, ${estado.ip}` },
    }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client", () => ({
  get supabase() {
    return estado.publico;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.servidor;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/rate-limit.server")>()),
  checkRateLimit: async (chave: string, limite: number) => {
    const uso = (estado.usados.get(chave) ?? 0) + 1;
    estado.usados.set(chave, uso);
    return { allowed: uso <= limite, count: uso, retryAfter: 60 };
  },
}));

const { getBarberCatalogProfile } = await import("@/lib/loja/barber-catalog.server");
const { contatosDasLojas } = await import("@/lib/cliente/contatos-das-lojas");

const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const SEM_DONO = "sem-dono";
const TELEFONES: Record<string, string> = { [LOJA]: "61900000001", [OUTRA]: "61900000002" };
const perfil = (shop_id: string | null, slug: string) => ({
  profile_id: slug,
  shop_id,
  slug,
  name: slug,
  city: "Brasília",
  phone: null,
  published: true,
  image_path: null,
  source_kind: "SHOP",
});
const servidor = () => estado.servidor as Banco;

beforeEach(() => {
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  estado.ip = "203.0.113.7";
  estado.usados.clear();
  estado.publico = makeSupabaseMock({
    barber_catalog_profiles_scoped: [
      perfil(LOJA, "loja"),
      perfil(OUTRA, "outra"),
      perfil(null, SEM_DONO),
    ],
  });
  estado.servidor = makeSupabaseMock(
    {},
    {
      rpc: {
        brizu_telefone_da_vitrine: (a: unknown) => ({
          data: TELEFONES[(a as { _shop_id: string })._shop_id] ?? null,
          error: null,
        }),
      },
    },
  );
});

describe("telefone da vitrine", () => {
  it("a página do estabelecimento mostra o telefone dele", async () => {
    await expect(getBarberCatalogProfile({ data: { slug: "loja" } })).resolves.toMatchObject({
      name: "loja",
      phone: "61900000001",
    });
  });

  it("perfil sem dono não tem telefone, e nada é pedido", async () => {
    await expect(getBarberCatalogProfile({ data: { slug: SEM_DONO } })).resolves.toMatchObject({
      phone: null,
    });
    expect(servidor().chamadasRpc).toEqual([]);
  });

  it("ATAQUE: copiar os telefones em laço para no limite do IP, e a página segue abrindo", async () => {
    let comTelefone = 0;
    for (let i = 0; i < 200; i++) {
      const pagina = await getBarberCatalogProfile({ data: { slug: i % 2 ? "loja" : "outra" } });
      expect(pagina?.name).toBeTruthy();
      if (pagina?.phone) comTelefone++;
    }
    expect(comTelefone).toBe(120);
    expect(servidor().chamadasRpc).toHaveLength(120);
    // acabou o balde deste IP; outro IP não é afetado
    await expect(getBarberCatalogProfile({ data: { slug: "loja" } })).resolves.toMatchObject({
      phone: null,
    });
    estado.ip = "198.51.100.9";
    await expect(getBarberCatalogProfile({ data: { slug: "loja" } })).resolves.toMatchObject({
      phone: "61900000001",
    });
  });

  it("falha do banco: página sem telefone, sem erro", async () => {
    estado.servidor = makeSupabaseMock(
      {},
      {
        rpc: {
          brizu_telefone_da_vitrine: () => ({
            data: null,
            error: { message: "function does not exist", code: "PGRST202" },
          }),
        },
      },
    );
    await expect(getBarberCatalogProfile({ data: { slug: "loja" } })).resolves.toMatchObject({
      name: "loja",
      phone: null,
    });
  });

  it("próximos agendamentos: o contato vem numa leitura só, da função do banco", async () => {
    const linha = { address: "Rua 1", city: "Brasília", phone: "6130000000", whatsapp: null };
    estado.publico = makeSupabaseMock(
      {},
      {
        rpc: {
          brizu_contato_das_minhas_lojas: () => ({
            data: [{ shop_id: LOJA, ...linha }],
            error: null,
          }),
        },
      },
    );
    const { contatos, falhou } = await contatosDasLojas([LOJA, OUTRA, LOJA]);
    expect(falhou).toBe(false);
    expect([...contatos]).toEqual([[LOJA, linha]]);
    expect((estado.publico as Banco).chamadasRpc).toHaveLength(1);
    expect(servidor().chamadasRpc).toEqual([]);
  });

  it("próximos agendamentos: erro na leitura vira falhou, sem contato", async () => {
    estado.publico = makeSupabaseMock(
      {},
      {
        rpc: {
          brizu_contato_das_minhas_lojas: () => ({
            data: null,
            error: { message: "rede", code: "57014" },
          }),
        },
      },
    );
    await expect(contatosDasLojas([LOJA])).resolves.toEqual({
      contatos: new Map(),
      falhou: true,
    });
  });

  it("servidor do banco fora do ar: a página abre, só sem o telefone", async () => {
    servidor().rpc = (() => {
      throw new Error("sem conexão");
    }) as never;
    await expect(getBarberCatalogProfile({ data: { slug: "loja" } })).resolves.toMatchObject({
      slug: "loja",
      phone: null,
    });
  });
});

describe("datas com horário diferente na página", () => {
  const comDatas = (resposta: { data: unknown; error: unknown }) => {
    estado.publico = makeSupabaseMock(
      { barber_catalog_profiles_scoped: [perfil(LOJA, "loja")] },
      { rpc: { brizu_dias_especiais_publicos: () => resposta } },
    );
    return getBarberCatalogProfile({ data: { slug: "loja" } });
  };

  it("falha na leitura: a página sabe que não conferiu", async () => {
    await expect(
      comDatas({ data: null, error: { message: "falhou", code: "PGRST000" } }),
    ).resolves.toMatchObject({ name: "loja", dias_especiais_incertos: true });
  });

  it("nenhuma data: sem aviso", async () => {
    const pagina = await comDatas({ data: [], error: null });
    expect(pagina).not.toHaveProperty("dias_especiais_incertos");
    expect(pagina).not.toHaveProperty("dias_especiais");
  });
});
