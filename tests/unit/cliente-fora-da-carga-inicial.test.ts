import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TOKEN_RECUSADO } from "@/lib/conta/erro-de-sessao";

// Hidratação do /agendar, fatia 3: estes módulos caem na carga inicial (o pedaço
// de entrada ou o do /agendar). Um import estático de integrations/supabase/client
// em qualquer um deles traz o supabase-js de volta para antes do primeiro toque.
const NA_CARGA_INICIAL = [
  "src/integrations/supabase/auth-attacher.ts",
  "src/components/mobile/native-shell.tsx",
  "src/lib/loja/catalogo-para-agendar.ts",
  "src/routes/agendar.$shopSlug.tsx",
  "src/components/booking-wizard/use-fotos-proprias.ts",
  "src/routes/blog.index.tsx",
  "src/routes/blog.$slug.tsx",
];

const ler = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");

// import estático ou re-export de valor (não `import type`), só de efeito
// colateral ou require, pelo alias ou por caminho relativo qualquer (o import
// dinâmico é o que o carregador faz, e só ele deve fazer)
const CLIENT = String.raw`["'](?:@\/integrations\/supabase|(?:\.{1,2}\/)+(?:integrations\/supabase\/)?)\/?client["']`;
const IMPORTS_DO_CLIENTE = [
  String.raw`(?:import|export)\s+(?!type\b)[^;]*from\s+` + CLIENT,
  String.raw`import\s+` + CLIENT,
  String.raw`require\(\s*` + CLIENT,
].map((padrao) => new RegExp(padrao));

function semClienteEstatico(codigo: string) {
  for (const padrao of IMPORTS_DO_CLIENTE) expect(codigo).not.toMatch(padrao);
}

describe("cliente do Supabase fora da carga inicial", () => {
  it.each(NA_CARGA_INICIAL)("%s: só pelo carregador sob demanda", (arquivo) => {
    const codigo = ler(arquivo);
    semClienteEstatico(codigo);
    expect(codigo).toMatch(/carregarSupabase/);
  });
});

// Dimensão 5, F5: a lista fixa acima deixou passar use-fotos-proprias.ts (4e878585),
// que pôs o supabase-js de volta no /agendar. Toda a pasta do assistente de
// agendamento cai na carga inicial do /agendar; só o formulário de dados
// (StepClientInfo, que já desce sob demanda) pode importar o cliente direto.
const SOB_DEMANDA_NA_PASTA = new Set(["StepClientInfo.tsx"]);
const PASTA_DO_ASSISTENTE = "src/components/booking-wizard";

describe("assistente de agendamento sem o cliente do Supabase estático", () => {
  const arquivos = readdirSync(new URL(`../../${PASTA_DO_ASSISTENTE}`, import.meta.url)).filter(
    (f) => /\.(ts|tsx)$/.test(f) && !SOB_DEMANDA_NA_PASTA.has(f),
  );

  it("a varredura acha os arquivos da pasta", () => {
    expect(arquivos.length).toBeGreaterThan(10);
  });

  it.each(arquivos)("%s: sem import estático de integrations/supabase/client", (arquivo) => {
    semClienteEstatico(ler(`${PASTA_DO_ASSISTENTE}/${arquivo}`));
  });
});

const carga = vi.hoisted(() => ({
  falhar: false,
  pendurarSessao: false,
  erroNaLeitura: null as null | Error,
  semSessao: false,
  carregou: 0,
  renovacao: null as null | { status?: number; code?: string; name?: string },
  trocaDeSessao: false,
  segurar: null as null | Promise<void>,
  token: "tok",
  renovou: 0,
  saiu: [] as unknown[],
}));
vi.mock("@/integrations/supabase/client-sob-demanda", () => ({
  carregarSupabase: () => {
    carga.carregou += 1;
    if (carga.falhar) return Promise.reject(new Error("rede caiu"));
    return Promise.resolve({
      auth: {
        getSession: () =>
          carga.pendurarSessao
            ? new Promise(() => {})
            : Promise.resolve({
                data: {
                  session:
                    carga.erroNaLeitura || carga.semSessao ? null : { access_token: carga.token },
                },
                error: carga.erroNaLeitura,
              }),
        refreshSession: async () => {
          carga.renovou += 1;
          if (carga.segurar) await carga.segurar;
          if (carga.trocaDeSessao) carga.token = "tok-da-outra-conta";
          return { data: { session: null }, error: carga.renovacao };
        },
        signOut: async (opcoes: unknown) => {
          carga.saiu.push(opcoes);
          return { error: null };
        },
      },
    });
  },
}));

describe("middleware das server functions com o cliente sob demanda", () => {
  // O primeiro caso pagava o import() frio do auth-attacher (puxa o @tanstack/react-start) dentro do
  // seu prazo de 5 s, e estourava com a suíte inteira em paralelo. Aqui o custo fica no hook (prazo
  // próprio); os mocks do arquivo são içados, então valem para este import também.
  beforeAll(async () => {
    await import("@/integrations/supabase/auth-attacher");
  }, 60_000);

  beforeEach(() => {
    carga.falhar = false;
    carga.pendurarSessao = false;
    carga.erroNaLeitura = null;
    carga.semSessao = false;
    carga.carregou = 0;
    carga.renovacao = null;
    carga.trocaDeSessao = false;
    carga.segurar = null;
    carga.token = "tok";
    carga.renovou = 0;
    carga.saiu = [];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_SUPABASE_URL", "http://localhost:8100");
  });

  /** Navegador com estas chaves no localStorage. */
  function chaves(...lista: string[]) {
    vi.stubGlobal("window", {
      localStorage: { length: lista.length, key: (i: number) => lista[i] ?? null },
    });
  }
  const QUEM_ENTROU = "sb-localhost-auth-token";

  async function middleware() {
    const { attachSupabaseAuth } = await import("@/integrations/supabase/auth-attacher");
    return (
      attachSupabaseAuth.options as unknown as {
        client: (a: { next: (o: { headers: Record<string, string> }) => unknown }) => unknown;
      }
    ).client;
  }
  async function rodar() {
    const next = vi.fn((o: { headers: Record<string, string> }) => o);
    await (
      await middleware()
    )({ next });
    return next;
  }

  it("visitante: sai na hora sem token, sem baixar o cliente", async () => {
    chaves("preferencia");
    const next = await rodar();
    expect(next).toHaveBeenCalledWith({ headers: {} });
    expect(carga.carregou).toBe(0);
  });

  it("quem entrou: anexa o token", async () => {
    chaves("preferencia", QUEM_ENTROU);
    const next = await rodar();
    expect(next).toHaveBeenCalledWith({ headers: { Authorization: "Bearer tok" } });
  });

  it("sessão grande, fatiada (.0, .1): também conta como quem entrou", async () => {
    chaves(`${QUEM_ENTROU}.0`, `${QUEM_ENTROU}.1`);
    const next = await rodar();
    expect(next).toHaveBeenCalledWith({ headers: { Authorization: "Bearer tok" } });
  });

  it("quem entrou e o pedaço do cliente não baixou: a chamada falha, nunca segue anônima", async () => {
    chaves(QUEM_ENTROU);
    carga.falhar = true;
    const next = vi.fn();
    await expect((await middleware())({ next })).rejects.toThrow("rede caiu");
    expect(next).not.toHaveBeenCalled();
  });

  it("quem entrou e a renovação do token falhou (erro sem rejeição): a chamada falha", async () => {
    chaves(QUEM_ENTROU);
    carga.erroNaLeitura = new Error("refresh falhou");
    const next = vi.fn();
    await expect((await middleware())({ next })).rejects.toThrow("refresh falhou");
    expect(next).not.toHaveBeenCalled();
  });

  it("quem entrou mas a leitura voltou sem sessão e sem erro: a chamada falha, nunca anônima", async () => {
    chaves(QUEM_ENTROU);
    carga.semSessao = true;
    const next = vi.fn();
    await expect((await middleware())({ next })).rejects.toThrow("sessão guardada sem token");
    expect(next).not.toHaveBeenCalled();
  });

  it("quem entrou e a leitura pendurou: no prazo a chamada falha (repetível)", async () => {
    chaves(QUEM_ENTROU);
    carga.pendurarSessao = true;
    const { PRAZO_DO_TOKEN_MS } = await import("@/integrations/supabase/auth-attacher");
    const cliente = await middleware();
    vi.useFakeTimers();
    try {
      const next = vi.fn();
      const chamada = Promise.resolve(cliente({ next })).then(
        () => "seguiu",
        (erro: Error) => erro.message,
      );
      await vi.advanceTimersByTimeAsync(PRAZO_DO_TOKEN_MS - 1);
      expect(next).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await chamada).toBe("prazo do token esgotado");
      expect(next).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a decisão é tirada antes da espera: a chave sumir no meio não vira anônimo", async () => {
    const lista = [QUEM_ENTROU];
    vi.stubGlobal("window", {
      localStorage: {
        get length() {
          return lista.length;
        },
        key: (i: number) => lista[i] ?? null,
      },
    });
    carga.erroNaLeitura = new Error("refresh inválido");
    const cliente = await middleware();
    const next = vi.fn();
    const chamada = Promise.resolve(cliente({ next }));
    lista.length = 0; // o auth-js apaga a sessão ao falhar a renovação
    await expect(chamada).rejects.toThrow("refresh inválido");
    expect(next).not.toHaveBeenCalled();
  });

  // R64: conta bloqueada no meio do uso. O token ainda parece bom no navegador
  async function recusada(mensagem: string) {
    chaves(QUEM_ENTROU);
    const next = vi.fn(() => Promise.reject(new Error(mensagem)));
    await expect((await middleware())({ next })).rejects.toThrow(mensagem);
    await new Promise((r) => setTimeout(r, 0));
    expect(next).toHaveBeenCalledTimes(1);
  }

  it.each([
    ["conta bloqueada", { status: 400, code: "user_banned" }],
    ["sessão apagada", { status: 400, name: "AuthSessionMissingError" }],
    ["renovação que não existe mais", { status: 400, code: "refresh_token_not_found" }],
  ])("servidor recusou e o Auth também (%s): sai deste aparelho", async (_, renovacao) => {
    carga.renovacao = renovacao;
    await recusada(TOKEN_RECUSADO);
    expect(carga.saiu).toEqual([{ scope: "local" }]);
  });

  it.each([
    ["renovou", null],
    ["limite de pedidos", { status: 429, code: "over_request_rate_limit" }],
    ["403 de proxy, sem código", { status: 403 }],
    ["Auth fora", { status: 503 }],
    ["rede caiu", {}],
  ])("servidor recusou, mas o Auth não (%s): ninguém é desconectado", async (_, renovacao) => {
    carga.renovacao = renovacao;
    await recusada(TOKEN_RECUSADO);
    expect(carga.renovou).toBe(1);
    expect(carga.saiu).toEqual([]);
  });

  it("outra conta entrou enquanto o Auth respondia: a sessão nova fica", async () => {
    carga.renovacao = { status: 400, code: "user_banned" };
    carga.trocaDeSessao = true;
    await recusada(TOKEN_RECUSADO);
    expect(carga.renovou).toBe(1);
    expect(carga.saiu).toEqual([]);
  });

  it("a conta que entrou no lugar também foi recusada, com a primeira conferência no ar: ela sai", async () => {
    chaves(QUEM_ENTROU);
    carga.renovacao = { status: 400, code: "user_banned" };
    let soltar = () => {};
    carga.segurar = new Promise<void>((r) => (soltar = r));
    const cliente = await middleware();
    const next = () => Promise.reject(new Error(TOKEN_RECUSADO));
    await expect(cliente({ next })).rejects.toThrow(TOKEN_RECUSADO);
    await new Promise((r) => setTimeout(r, 0));
    expect(carga.renovou).toBe(1);

    carga.segurar = null;
    carga.token = "tok-da-outra-conta";
    await recusada(TOKEN_RECUSADO);
    expect(carga.saiu).toEqual([{ scope: "local" }]);

    soltar();
    await new Promise((r) => setTimeout(r, 0));
    expect(carga.saiu).toHaveLength(1);
  });

  it("várias chamadas recusadas juntas: confere e sai uma vez só", async () => {
    carga.renovacao = { status: 400, code: "user_banned" };
    await Promise.all([1, 2, 3].map(() => recusada(TOKEN_RECUSADO)));
    expect(carga.renovou).toBe(1);
    expect(carga.saiu).toHaveLength(1);
  });

  it("outro erro da função não mexe na sessão", async () => {
    carga.renovacao = { status: 403 };
    await recusada("Unavailable: auth service");
    expect(carga.renovou).toBe(0);
    expect(carga.saiu).toEqual([]);
  });

  it("só a chave deste projeto conta; sem URL do build, nenhuma conta", async () => {
    const { sessaoGuardada } = await import("@/integrations/supabase/auth-attacher");
    chaves("sb-outroprojeto-auth-token");
    expect(sessaoGuardada()).toBe("nao");
    vi.stubEnv("VITE_SUPABASE_URL", "");
    chaves(QUEM_ENTROU);
    expect(sessaoGuardada()).toBe("nao");
  });

  it("armazenamento ilegível e sem token: segue como visitante, sem travar o site", async () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("bloqueado");
      },
    });
    carga.falhar = true;
    const next = await rodar();
    expect(next).toHaveBeenCalledWith({ headers: {} });
  });

  it("armazenamento ilegível mas entrou nesta página: anexa o token", async () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("bloqueado");
      },
    });
    const next = await rodar();
    expect(next).toHaveBeenCalledWith({ headers: { Authorization: "Bearer tok" } });
  });
});
