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
const { buscarTelefoneDaVitrine } = await import("@/lib/loja/telefone-da-vitrine.functions");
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
    // o mesmo balde vale para o pedido avulso; outro IP não é afetado
    await expect(buscarTelefoneDaVitrine({ data: { shopId: LOJA } })).resolves.toBeNull();
    estado.ip = "198.51.100.9";
    await expect(buscarTelefoneDaVitrine({ data: { shopId: LOJA } })).resolves.toBe("61900000001");
  });

  it("o pedido avulso exige conta e aceita um estabelecimento só", async () => {
    expect((buscarTelefoneDaVitrine as unknown as { protegida: boolean }).protegida).toBe(true);
    for (const data of [{ shopId: [LOJA, OUTRA] }, { shopId: "x" }, { shopId: LOJA, mais: 1 }]) {
      await expect(buscarTelefoneDaVitrine({ data } as never)).rejects.toThrow();
    }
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

  it("próximos agendamentos: cada estabelecimento da conta com o seu telefone", async () => {
    const { contatos, falhou } = await contatosDasLojas([LOJA, OUTRA, LOJA]);
    expect(falhou).toBe(false);
    expect([...contatos].map(([id, c]) => [id, c.phone, c.city])).toEqual([
      [LOJA, "61900000001", "Brasília"],
      [OUTRA, "61900000002", "Brasília"],
    ]);
    expect(servidor().chamadasRpc).toHaveLength(2);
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
