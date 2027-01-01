import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* Contagem anônima do caminho no site (20261124003775): só com o sinal do build, sem nada guardado no aparelho. */
const mocks = vi.hoisted(() => ({
  sessao: null as object | null,
  ocio: [] as Array<() => void>,
  enviados: [] as Array<[string, unknown]>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: mocks.sessao } }) } },
}));
vi.mock("@/lib/infra/envio-no-ocio", () => ({
  agendarNoOcio: (fn: () => void) => void mocks.ocio.push(fn),
  enviarSemEsperar: (endereco: string, corpo: string) =>
    void mocks.enviados.push([endereco, JSON.parse(corpo)]),
}));

const atributos = new Set<string>();
const proibido = () => {
  throw new Error("a contagem não guarda nada no aparelho");
};

/** Uma página recém-carregada neste endereço. */
async function abrir(busca = "") {
  vi.resetModules();
  vi.stubGlobal("window", {
    location: { search: busca },
    get localStorage() {
      return proibido();
    },
    get sessionStorage() {
      return proibido();
    },
  });
  vi.stubGlobal("document", {
    documentElement: { hasAttribute: (a: string) => atributos.has(a) },
    get cookie() {
      return proibido();
    },
  });
  return import("@/lib/medicao/passos-do-site");
}
const ocioso = async () => {
  mocks.ocio.splice(0).forEach((fn) => fn());
  await vi.dynamicImportSettled();
  await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  mocks.sessao = null;
  mocks.ocio.length = 0;
  mocks.enviados.length = 0;
  atributos.clear();
  vi.stubEnv("VITE_MEDICAO_DO_SITE", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("contagem do caminho no site", () => {
  it("o build liga a contagem, e a política diz o que se conta e por quanto tempo", () => {
    const ler = (arquivo: string) => readFileSync(arquivo, "utf8").replace(/\s+/g, " ");
    expect(ler("Dockerfile")).toContain("ARG VITE_MEDICAO_DO_SITE=true");
    expect(ler("Dockerfile")).toContain("ENV VITE_MEDICAO_DO_SITE=$VITE_MEDICAO_DO_SITE");
    // texto aprovado pela dona: muda junto com o que se conta
    expect(ler("src/routes/politica.tsx")).toContain(
      "No site, também contamos, por dia, quantas vezes a parte para negócios da página inicial e a página de planos foram vistas, quantas vezes o cadastro de empresa foi começado e, quando a visita vem de um link nosso, de qual rede social ou buscador ela veio. Essa contagem não usa cookie, não guarda nada no seu aparelho e não identifica ninguém. O IP é usado só de forma embaralhada e temporária, para barrar abuso. Os totais são apagados depois de 13 meses.",
    );
    expect(ler("supabase/migrations/20261124003775_brizu_caminho_ate_assinar.sql")).toMatch(
      /DELETE FROM private\.brizu_passos_do_site WHERE dia < [^;]*interval '13 months'/,
    );
  });

  it.each(["", "false", "1", "TRUE"])("com a configuração em %j, não sai nada", async (valor) => {
    vi.stubEnv("VITE_MEDICAO_DO_SITE", valor);
    const { contarPassoDoSite } = await abrir();
    contarPassoDoSite("planos");
    contarPassoDoSite("cadastro");
    await ocioso();
    expect(mocks.enviados).toEqual([]);
  });

  it("manda só o passo, no ócio, uma vez por página carregada", async () => {
    const { contarPassoDoSite } = await abrir();
    contarPassoDoSite("planos");
    contarPassoDoSite("planos");
    expect(mocks.enviados).toEqual([]);
    await ocioso();
    expect(mocks.enviados).toEqual([["/api/public/passo-do-site", { passo: "planos" }]]);
  });

  it("o começo do cadastro sai na hora: o clique seguinte pode deixar o site", async () => {
    const { contarPassoDoSite } = await abrir();
    contarPassoDoSite("cadastro");
    expect(mocks.enviados).toEqual([["/api/public/passo-do-site", { passo: "cadastro" }]]);
  });

  it("quem já entrou na conta não conta", async () => {
    mocks.sessao = { user: {} };
    const { contarPassoDoSite } = await abrir();
    contarPassoDoSite("negocios");
    await ocioso();
    expect(mocks.enviados).toEqual([]);
  });

  it("no aplicativo não conta", async () => {
    atributos.add("data-app-nativo");
    const { contarPassoDoSite } = await abrir();
    contarPassoDoSite("planos");
    await ocioso();
    expect(mocks.enviados).toEqual([]);
  });

  it("a origem da chegada vale depois de o endereço mudar", async () => {
    const { contarPassoDoSite, lembrarOrigem } = await abrir(
      "?utm_source=Instagram&utm_term=maria",
    );
    lembrarOrigem();
    window.location.search = "";
    contarPassoDoSite("planos");
    await ocioso();
    expect(mocks.enviados).toEqual([
      ["/api/public/passo-do-site", { passo: "planos", origem: "instagram" }],
    ]);
  });

  it("origem fora da lista não sai do navegador", async () => {
    const { contarPassoDoSite } = await abrir("?utm_source=maria@exemplo.com");
    contarPassoDoSite("cadastro");
    expect(mocks.enviados).toEqual([["/api/public/passo-do-site", { passo: "cadastro" }]]);
  });
});
