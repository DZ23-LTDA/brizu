import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/** R64: o que cada rota faz quando alguém a chama em laço, forja o IP ou aponta o servidor para outro host. */
type Fn = {
  validar: (d: unknown) => unknown;
  executar: (a: { data: unknown; context?: { userId: string } }) => Promise<unknown>;
  protegida: boolean;
};
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** Uso já feito por balde; o limite é o que a rota pede. */
  usados: new Map<string, number>(),
  chaves: [] as string[],
  ip: "203.0.113.7",
}));

vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  createServerFn: () => {
    const fn = { validar: (d: unknown) => d, protegida: false } as Fn;
    const cadeia = {
      middleware: (m: unknown[]) => ((fn.protegida = m.length > 0), cadeia),
      validator: (v: Fn["validar"]) => ((fn.validar = v), cadeia),
      handler: (h: Fn["executar"]) => ((fn.executar = h), fn),
    };
    return cadeia;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
}));
const pedido = () =>
  new Request("http://localhost/", {
    // o 1º salto é escrito por quem chama; o último, pelo nosso proxy
    headers: { "x-forwarded-for": `${Math.random()}, ${estado.ip}` },
  });
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => pedido(),
  getRequestHeader: (nome: string) => pedido().headers.get(nome),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client", () => ({
  get supabase() {
    return estado.sb;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/rate-limit.server")>()),
  checkRateLimit: async (chave: string, limite: number) => {
    estado.chaves.push(chave);
    const uso = (estado.usados.get(chave) ?? 0) + 1;
    estado.usados.set(chave, uso);
    return { allowed: uso <= limite, count: uso, retryAfter: 60 };
  },
}));

const semLojas = () => ({ data: { items: [], total: 0 }, error: null });
const buscar = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  vi.stubGlobal("fetch", buscar);
  buscar.mockReset().mockImplementation(async () => Response.json({}));
  estado.usados.clear();
  estado.chaves.length = 0;
  estado.sb = makeSupabaseMock(
    {
      newsletter_subscribers: [
        { id: "n1", email: "ja@exemplo.com", confirmed: true, unsubscribed_at: "2026-01-01" },
      ],
      blog_public_posts: [],
      platform_audit_log: [],
    },
    {
      gravar: true,
      unicas: { newsletter_subscribers: ["email"] },
      rpc: { search_barber_catalog: semLojas, search_barber_catalog_nearby: semLojas },
    },
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const chamar = (fn: unknown, data: unknown) => {
  const f = fn as Fn;
  return f.executar({ data: f.validar(data), context: { userId: "u-1" } });
};
/**
 * Repete até a rota recusar; devolve quantas passaram. O teste que estoura o tempo não para sozinho: sem o sinal, as
 * chamadas dele entrariam na contagem do teste seguinte.
 */
async function ateRecusar(signal: AbortSignal, uma: () => Promise<boolean>, maximo = 400) {
  for (let i = 0; i < maximo; i++) {
    signal.throwIfAborted();
    const seguiu = await uma();
    signal.throwIfAborted();
    if (!seguiu) return i;
  }
  return Infinity;
}
const passou = (p: Promise<unknown>) =>
  p.then(
    () => true,
    () => false,
  );

describe("limites", () => {
  it("busca do catálogo: 300 por IP, mesmo trocando o 1º salto do cabeçalho a cada pedido", async ({
    signal,
  }) => {
    const { searchBarberCatalog } = await import("@/lib/loja/barber-catalog.server");
    const uma = () => passou(chamar(searchBarberCatalog, { city: "Curitiba", state: "PR" }));
    expect(await ateRecusar(signal, uma)).toBe(300);
    expect(estado.sb!.chamadasRpc).toHaveLength(300);
    // "Mostrar mais resultados" (R58 F0.3) gasta o mesmo limite, conferido antes de ir ao banco
    await expect(
      chamar(searchBarberCatalog, { city: "Curitiba", state: "PR", cursor: "c2" }),
    ).rejects.toThrow("rate_limit_exceeded");
    expect(estado.sb!.chamadasRpc).toHaveLength(300);
    // outro IP segue buscando
    estado.ip = "198.51.100.9";
    expect(await uma()).toBe(true);
    estado.ip = "203.0.113.7";
  });

  it("perto de mim: 30 por IP, com ou sem cursor, e a recusada não gasta o teto do site", async ({
    signal,
  }) => {
    const { buscarCatalogoPerto } = await import("@/lib/loja/catalogo-perto.functions");
    let n = 0;
    const uma = () => {
      const cursor = n++ ? `c${n}` : undefined;
      return passou(chamar(buscarCatalogoPerto, { latitude: -25.4, longitude: -49.2, cursor }));
    };
    expect(await ateRecusar(signal, uma)).toBe(30);
    expect(estado.sb!.chamadasRpc).toHaveLength(30);
    expect(estado.usados.get("catalogo-perto:global")).toBe(30);
  });

  it("CEP e CNPJ: só para quem entrou, 60 por hora somados, sem chamar o provedor depois", async ({
    signal,
  }) => {
    const { lookupCep, lookupCnpj } = await import("@/lib/clientes/lookup.functions");
    for (const fn of [lookupCep, lookupCnpj]) expect((fn as unknown as Fn).protegida).toBe(true);
    expect(await ateRecusar(signal, () => passou(chamar(lookupCep, { cep: "80010000" })))).toBe(60);
    expect(await passou(chamar(lookupCnpj, { cnpj: "11.222.333/0001-81" }))).toBe(false);
    expect(buscar).toHaveBeenCalledTimes(60);
  });

  it("conclusão da passkey: 20 em 5 minutos por IP, e depois nem lê o banco", async () => {
    const { finishPasskeyAuthentication } = await import("@/lib/conta/passkeys.functions");
    const { executar } = finishPasskeyAuthentication as unknown as Fn;
    estado.usados.set(`passkey:finish:${estado.ip}`, 20);
    await expect(executar({ data: {} })).resolves.toMatchObject({ ok: false });
    expect(estado.sb!.chamadas).toEqual([]);
  });

  it.for(["rss", "sitemap"])(
    "blog %s: o balde é o IP do proxy, não o escrito por quem chama",
    async (r, { signal }) => {
      const { Route } =
        r === "rss"
          ? await import("@/routes/api/public/blog/rss.xml")
          : await import("@/routes/api/public/blog/sitemap.xml");
      const { GET } = (
        Route as unknown as {
          options: {
            server: { handlers: { GET: (a: { request: Request }) => Promise<Response> } };
          };
        }
      ).options.server.handlers;
      const uma = async () => (await GET({ request: pedido() })).status === 200;
      expect(await ateRecusar(signal, uma)).toBe(60);
    },
  );

  it("auditoria da plataforma grava o IP do proxy, e nada quando ele é desconhecido", async () => {
    const { logPlatformAudit } = await import("@/lib/plataforma/platform-audit.server");
    const evento = { action: "x", actor_id: "u-1" } as unknown as Parameters<
      typeof logPlatformAudit
    >[0];
    await logPlatformAudit(evento);
    vi.stubEnv("TRUSTED_IP_HEADER", "x-real-ip");
    await logPlatformAudit(evento);
    expect(estado.sb!.tabelas.platform_audit_log!.map((l) => l.ip_address)).toEqual([
      "203.0.113.7",
      null,
    ]);
  });
});

describe("newsletter do blog", () => {
  const inscrever = async (email: string) =>
    chamar((await import("@/lib/conteudo/newsletter.functions")).inscreverNaNewsletter, { email });
  const linhas = () => estado.sb!.tabelas.newsletter_subscribers!;

  it("visitante se inscreve: linha sem confirmação", async () => {
    await expect(inscrever(" Nova@Exemplo.com ")).resolves.toEqual({ ok: true });
    expect(linhas().at(-1)).toMatchObject({
      email: "nova@exemplo.com",
      source: "blog",
      confirmed: false,
    });
  });

  it("e-mail repetido: mesma resposta, e a linha de quem cancelou não muda", async () => {
    const antes = structuredClone(linhas());
    await expect(inscrever("ja@exemplo.com")).resolves.toEqual({ ok: true });
    expect(linhas()).toEqual(antes);
  });

  it("e-mail inválido e repetição em massa são recusados sem gravar", async ({ signal }) => {
    await expect(inscrever("sem-arroba")).rejects.toThrow();
    let n = 0;
    const uma = async () => ((await inscrever(`p${n++}@exemplo.com`)) as { ok: boolean }).ok;
    expect(await ateRecusar(signal, uma)).toBe(20);
    expect(linhas()).toHaveLength(21);
  });
});

describe("importador do AppBarber: o servidor só liga para o AppBarber", () => {
  const raspar = async (profileUrl: string) =>
    (await import("@/lib/loja/appbarber-scrape.server")).scrapeAndUploadAppBarberPhotos({
      profileUrl,
      slug: "x",
    });
  const chamados = () => buscar.mock.calls.map(([u]) => String(u));
  const PAGINA = "https://www.appbarber.com.br/loja";

  it.each([
    "http://169.254.169.254/latest/meta-data",
    "https://appbarber.com.br.atacante.example/loja",
    "https://appbarber.com.br@10.0.0.5/loja",
    "https://appbarber.com.br:8443/loja",
    "http://appbarber.com.br/loja",
  ])("%s: nenhuma conexão", async (url) => {
    await expect(raspar(url)).resolves.toEqual([]);
    expect(buscar).not.toHaveBeenCalled();
  });

  it.each([
    ["para dentro da rede", "http://10.0.0.5/admin"],
    ["para dentro da rede, com https", "https://10.0.0.5/admin"],
    ["para o próprio AppBarber sem https", "http://www.appbarber.com.br/loja"],
  ])("redirecionamento %s não é seguido", async (_caso, location) => {
    buscar.mockResolvedValue(new Response(null, { status: 302, headers: { location } }));
    await expect(raspar(PAGINA)).resolves.toEqual([]);
    expect(chamados()).toEqual([PAGINA]);
    expect(buscar.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it("foto de outro host citada na página não é baixada", async () => {
    buscar.mockResolvedValue(
      new Response('<img src="https://10.0.0.5/foto.jpg">', {
        headers: { "content-type": "text/html" },
      }),
    );
    await expect(raspar(PAGINA)).resolves.toEqual([]);
    expect(chamados()).toEqual([PAGINA]);
  });

  it("página sem fim é cortada no teto", async () => {
    let enviados = 0;
    buscar.mockResolvedValue(
      new Response(
        new ReadableStream({
          pull(c) {
            enviados += 65_536;
            c.enqueue(new Uint8Array(65_536));
          },
        }),
        { headers: { "content-type": "text/html" } },
      ),
    );
    await expect(raspar(PAGINA)).resolves.toEqual([]);
    expect(enviados).toBeLessThan(3 * 1024 * 1024);
  });
});
