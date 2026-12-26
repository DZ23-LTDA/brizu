import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R101: o deep link para uma área protegida só navega depois que o servidor
 * confirma a sessão; sessão não confirmada leva ao login. Link público abre sempre.
 */
const ouvintes = vi.hoisted(() => new Map<string, (evento: unknown) => void>());
vi.mock("@/lib/mobile/plataforma", () => ({ platform: async () => "ios" }));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: async (nome: string, fn: (evento: unknown) => void) => {
      ouvintes.set(nome, fn);
      return { remove: vi.fn() };
    },
    exitApp: vi.fn(),
  },
}));
vi.mock("@capacitor/status-bar", () => ({
  StatusBar: { setOverlaysWebView: vi.fn(async () => undefined) },
}));
vi.mock("@capacitor/splash-screen", () => ({
  SplashScreen: { hide: vi.fn(async () => undefined) },
}));

const { initNativeBridge, stopNativeBridge, caminhoProtegido, resultadoDoErroDeSessao } =
  await import("@/lib/mobile/native-bridge");
const { sanitizeInternalRedirect } = await import("@/lib/conta/safe-redirect");
const { confirmarSessaoComPrazo } = await import("@/lib/conta/erro-de-sessao");
type ResultadoDaSessao = import("@/lib/mobile/native-bridge").ResultadoDaSessao;

async function abrirLink(
  url: string,
  revalidar: () => ResultadoDaSessao | Promise<ResultadoDaSessao>,
) {
  const navegar = vi.fn();
  await initNativeBridge({
    allowedHosts: ["brizu.com.br"],
    navigate: navegar,
    revalidateSession: revalidar,
  });
  ouvintes.get("appUrlOpen")?.({ url });
  await vi.waitFor(() => expect(navegar).toHaveBeenCalled());
  return navegar;
}

describe("deep link e revalidação da sessão (R101)", () => {
  beforeEach(() => ouvintes.clear());
  afterEach(() => {
    stopNativeBridge();
    vi.unstubAllGlobals();
  });

  it("área protegida com sessão confirmada navega ao destino", async () => {
    const navegar = await abrirLink(
      "https://brizu.com.br/admin/agenda?d=1",
      async () => "ok" as const,
    );
    expect(navegar).toHaveBeenCalledWith("/admin/agenda?d=1");
  });

  it("sessão recusada em área protegida vai ao login, sem abrir a tela", async () => {
    const navegar = await abrirLink(
      "https://brizu.com.br/admin/agenda?d=1",
      async () => "recusada" as const,
    );
    expect(navegar).toHaveBeenCalledTimes(1);
    expect(navegar).toHaveBeenCalledWith("/login?redirect=%2Fadmin%2Fagenda%3Fd%3D1");
  });

  it("falha na revalidação (rede caída, erro) também barra a área protegida", async () => {
    const navegar = await abrirLink("https://brizu.com.br/app/perfil", async () => {
      throw new Error("sem rede");
    });
    expect(navegar).toHaveBeenCalledWith("/login?redirect=%2Fapp%2Fperfil&motivo=sem-conexao");
  });

  it("link público abre mesmo sem sessão", async () => {
    const navegar = await abrirLink(
      "https://brizu.com.br/agendar/barbearia-x",
      async () => "recusada" as const,
    );
    expect(navegar).toHaveBeenCalledWith("/agendar/barbearia-x");
  });

  it("link público abre na hora, mesmo com a revalidação pendente", async () => {
    const navegar = await abrirLink(
      "https://brizu.com.br/agendar/barbearia-x",
      () => new Promise<ResultadoDaSessao>(() => {}),
    );
    expect(navegar).toHaveBeenCalledWith("/agendar/barbearia-x");
  });

  it("ao voltar do segundo plano com a sessão recusada, a área protegida aberta vai ao login", async () => {
    vi.stubGlobal("window", { location: { pathname: "/admin/agenda", search: "?d=1" } });
    const navegar = vi.fn();
    await initNativeBridge({
      allowedHosts: ["brizu.com.br"],
      navigate: navegar,
      revalidateSession: async () => "recusada" as const,
    });
    ouvintes.get("appStateChange")?.({ isActive: true });
    await vi.waitFor(() => expect(navegar).toHaveBeenCalled());
    expect(navegar).toHaveBeenCalledWith("/login?redirect=%2Fadmin%2Fagenda%3Fd%3D1");
  });

  it("ao voltar do segundo plano sem conexão, a tela aberta fica onde está", async () => {
    vi.stubGlobal("window", { location: { pathname: "/admin/agenda", search: "" } });
    const navegar = vi.fn();
    await initNativeBridge({
      allowedHosts: ["brizu.com.br"],
      navigate: navegar,
      revalidateSession: async () => "sem-conexao" as const,
    });
    ouvintes.get("appStateChange")?.({ isActive: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(navegar).not.toHaveBeenCalled();
  });

  it("host de terceiro não navega para lugar nenhum", async () => {
    const navegar = vi.fn();
    await initNativeBridge({
      allowedHosts: ["brizu.com.br"],
      navigate: navegar,
      revalidateSession: async () => "ok" as const,
    });
    ouvintes.get("appUrlOpen")?.({ url: "https://evil.tld/admin" });
    await new Promise((r) => setTimeout(r, 20));
    expect(navegar).not.toHaveBeenCalled();
  });

  it("rede caída em área protegida vai ao login com o motivo 'sem-conexao'", async () => {
    const navegar = await abrirLink(
      "https://brizu.com.br/app/perfil",
      async () => "sem-conexao" as const,
    );
    expect(navegar).toHaveBeenCalledWith("/login?redirect=%2Fapp%2Fperfil&motivo=sem-conexao");
  });

  it("resultado inesperado (fail-closed) não libera a área protegida", async () => {
    const navegar = await abrirLink(
      "https://brizu.com.br/admin",
      (async () => undefined) as unknown as () => Promise<ResultadoDaSessao>,
    );
    expect(navegar).toHaveBeenCalledWith("/login?redirect=%2Fadmin");
  });

  it("maiúsculas e codificação não escapam da conferência", () => {
    for (const p of [
      "/Admin",
      "/APP/perfil",
      "/%61dmin",
      "/%2561dmin/x",
      "/%zz",
      "/./admin",
      "/%2e/admin",
      "/x/../admin/agenda",
      "/%2e%2e/app",
      "/%2fadmin",
      "/%252fadmin",
      "//admin",
      "///app/x",
    ])
      expect(caminhoProtegido(p), p).toBe(true);
  });

  it("o destino de volta só aceita caminho interno (anti open redirect)", () => {
    for (const ruim of [
      "//evil.com",
      "https://evil.com",
      "/\\evil",
      "/\\/evil.com",
      "javascript:alert(1)",
    ])
      expect(sanitizeInternalRedirect(ruim), ruim).toBeNull();
    expect(sanitizeInternalRedirect("/admin/agenda?d=1")).toBe("/admin/agenda?d=1");
  });

  it("só erro que prova sessão inválida é 'recusada'; 5xx, timeout e rede são 'sem-conexao'", () => {
    expect(resultadoDoErroDeSessao({ name: "AuthSessionMissingError", status: 400 })).toBe(
      "recusada",
    );
    expect(resultadoDoErroDeSessao({ status: 401 })).toBe("recusada");
    expect(resultadoDoErroDeSessao({ status: 403, code: "bad_jwt" })).toBe("recusada");
    expect(resultadoDoErroDeSessao({ code: "session_not_found" })).toBe("recusada");
    expect(resultadoDoErroDeSessao({ status: 400, code: "user_banned" })).toBe("recusada");
    expect(resultadoDoErroDeSessao({ status: 503 })).toBe("sem-conexao");
    expect(resultadoDoErroDeSessao({ status: 500, code: "unexpected_failure" })).toBe(
      "sem-conexao",
    );
    expect(resultadoDoErroDeSessao({ name: "AuthRetryableFetchError", status: 0 })).toBe(
      "sem-conexao",
    );
    expect(resultadoDoErroDeSessao({})).toBe("sem-conexao");
  });

  it("confirmarSessaoComPrazo: ok, recusada, rede, lançamento e prazo estourado", async () => {
    const usuario = { data: { user: { id: "u" } }, error: null };
    expect(await confirmarSessaoComPrazo(async () => usuario)).toBe("ok");
    expect(await confirmarSessaoComPrazo(async () => ({ data: { user: null }, error: null }))).toBe(
      "recusada",
    );
    expect(
      await confirmarSessaoComPrazo(async () => ({ data: null, error: { status: 401 } })),
    ).toBe("recusada");
    expect(
      await confirmarSessaoComPrazo(async () => ({ data: null, error: { status: 503 } })),
    ).toBe("sem-conexao");
    expect(
      await confirmarSessaoComPrazo(async () => {
        throw new Error("sem rede");
      }),
    ).toBe("sem-conexao");
    // carregamento lento: passado o prazo, o getUser nem começa
    const getUser = vi.fn(async () => usuario);
    expect(
      await confirmarSessaoComPrazo(async (expirou) => {
        await new Promise((r) => setTimeout(r, 60));
        if (expirou()) throw new Error("prazo");
        return getUser();
      }, 20),
    ).toBe("sem-conexao");
    await new Promise((r) => setTimeout(r, 80));
    expect(getUser).not.toHaveBeenCalled();
    // chamada que nunca responde: o prazo (aqui 20 ms) devolve sem-conexao
    expect(await confirmarSessaoComPrazo(() => new Promise(() => {}), 20)).toBe("sem-conexao");
  });

  it("reconhece só as áreas sob _authenticated", () => {
    for (const p of [
      "/admin",
      "/admin/x",
      "/app/y?z=1",
      "/platform/users",
      "/conta/excluir",
      "/professional/agenda",
      "/comecar",
      "/escolher-contexto",
      "/sem-acesso",
      "/configurar",
    ])
      expect(caminhoProtegido(p), p).toBe(true);
    for (const p of ["/", "/login", "/agendar/x", "/b/x", "/contato", "/administracao", "/apps"])
      expect(caminhoProtegido(p), p).toBe(false);
  });
});
