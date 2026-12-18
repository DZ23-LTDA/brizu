import { afterEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import {
  CHAVES_DE_IA,
  conferirAmbienteNaPartida,
  conferirIaSimulada,
  IA_SIMULADA,
} from "@/lib/config/ambiente.server";
import { getProviderChain } from "@/lib/sofia/ai/ai-router.server";

/**
 * I1/F3a: a IA simulada do e2e (scripts/e2e/ia-simulada.mjs) só vale com a válvula
 * SOFIA_IA_SIMULADA e TODAS as condições juntas; faltando uma, a partida do servidor
 * falha, só com NOMES. Um deploy de verdade nunca passa por aqui: URL pública, Supabase
 * ou escuta fora do local, ou qualquer chave de IA de verdade, derrubam o boot em vez de
 * cair em silêncio na IA falsa.
 */
const OK = {
  [IA_SIMULADA]: "http://127.0.0.1:4020",
  SOFIA_AMBIENTE_DE_TESTE: "e2e",
  HOST: "127.0.0.1",
  SUPABASE_URL: "http://127.0.0.1:54321",
  PUBLIC_SITE_URL: "http://127.0.0.1:3100",
} as const;

afterEach(() => vi.unstubAllEnvs());

describe("válvula da IA simulada", () => {
  it("ausente: nada muda", () => {
    expect(conferirIaSimulada({})).toEqual({ simulada: false });
    expect(conferirIaSimulada({ [IA_SIMULADA]: "  " })).toEqual({ simulada: false });
  });

  it("com todas as condições: vale, apontando o /v1 da simulada", () => {
    expect(conferirIaSimulada({ ...OK })).toEqual({
      simulada: true,
      baseURL: "http://127.0.0.1:4020/v1",
    });
  });

  it.each([
    ["servidor escutando fora do local", { HOST: "0.0.0.0" }, /escuta/],
    [
      "URL não é loopback",
      { [IA_SIMULADA]: "https://api.openai.com" },
      /não é http:\/\/127\.0\.0\.1/,
    ],
    [
      "URL com caminho",
      { [IA_SIMULADA]: "http://127.0.0.1:4020/v1" },
      /não é http:\/\/127\.0\.0\.1/,
    ],
    [
      "URL com credencial",
      { [IA_SIMULADA]: "http://u:p@127.0.0.1:4020" },
      /não é http:\/\/127\.0\.0\.1/,
    ],
    [
      "sem a marca de ambiente de teste",
      { SOFIA_AMBIENTE_DE_TESTE: "" },
      /SOFIA_AMBIENTE_DE_TESTE/,
    ],
    ["marca com outro valor", { SOFIA_AMBIENTE_DE_TESTE: "producao" }, /SOFIA_AMBIENTE_DE_TESTE/],
    [
      "chave de IA de verdade (OpenAI)",
      { OPENAI_API_KEY: "sk-proj-segredo-real" },
      /OPENAI_API_KEY/,
    ],
    ["chave de IA de verdade (Gemini)", { GEMINI_API_KEY: "AIzaSegredoReal" }, /GEMINI_API_KEY/],
    ["Supabase não local", { SUPABASE_URL: "https://abc.supabase.co" }, /SUPABASE_URL/],
    ["Supabase ausente", { SUPABASE_URL: "" }, /SUPABASE_URL/],
    ["Supabase com credencial", { SUPABASE_URL: "http://u:p@127.0.0.1:54321" }, /SUPABASE_URL/],
    ["Supabase em outro esquema", { SUPABASE_URL: "ftp://127.0.0.1" }, /SUPABASE_URL/],
    [
      "URL pública do site é de verdade",
      { PUBLIC_SITE_URL: "https://brizu.com.br" },
      /PUBLIC_SITE_URL/,
    ],
    ["nenhuma URL do site declarada", { PUBLIC_SITE_URL: "", SITE_ORIGIN: "" }, /PUBLIC_SITE_URL/],
    ["origem do site é de verdade", { SITE_ORIGIN: "https://brizu.com.br" }, /SITE_ORIGIN/],
  ])("recusa: %s", (_nome, troca, esperado) => {
    const fonte = { ...OK, ...troca };
    expect(() => conferirIaSimulada(fonte)).toThrow(esperado);
    // nunca o valor, só o nome
    for (const valor of Object.values(troca)) {
      if (valor.length > 6)
        expect(() => conferirIaSimulada(fonte)).not.toThrow(
          new RegExp(valor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        );
    }
  });

  it("a chave de IA no formato do e2e convive com a simulada", () => {
    const chave = `ia_test_e2e${"ab12".repeat(8)}`;
    expect(conferirIaSimulada({ ...OK, OPENAI_API_KEY: chave }).simulada).toBe(true);
  });

  it("a partida do servidor falha quando a válvula está presente sem as condições", () => {
    const registro = { aviso: vi.fn(), erro: vi.fn() };
    expect(() => conferirAmbienteNaPartida({ ...OK, HOST: "0.0.0.0" }, registro)).toThrow(
      /SOFIA_IA_SIMULADA/,
    );
  });
});

describe("lista de chaves de IA", () => {
  it("cobre toda chave de IA que o roteador lê", () => {
    const pasta = "src/lib/sofia/ai";
    const fonte = readdirSync(pasta)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => readFileSync(`${pasta}/${f}`, "utf8"))
      .join("\n");
    const lidas = [
      ...new Set([...fonte.matchAll(/\b([A-Z][A-Z0-9_]*_API_KEY)\b/g)].map((x) => x[1] ?? "")),
    ];
    expect(lidas.length).toBeGreaterThan(3);
    for (const nome of lidas) expect(CHAVES_DE_IA, nome).toContain(nome);
  });
});

/** o ambiente de quem roda não pode mexer no resultado: chaves de IA vazias e escuta local */
function ambienteLimpo() {
  for (const nome of CHAVES_DE_IA) vi.stubEnv(nome, "");
  vi.stubEnv("NITRO_HOST", "");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("SITE_ORIGIN", "");
}

describe("roteador de IA com a válvula", () => {
  it("só existe o provedor simulado, sem chave de verdade nem reserva", () => {
    ambienteLimpo();
    for (const [nome, valor] of Object.entries(OK)) vi.stubEnv(nome, valor);
    const cadeia = getProviderChain("fast");
    expect(cadeia).toHaveLength(1);
    expect(cadeia[0]?.baseURL).toBe("http://127.0.0.1:4020/v1");
    expect(cadeia[0]?.authHeader).toBe("none");
  });

  it("a tarefa de imagem não tem provedor na simulada (erro claro em vez de modelo indefinido)", () => {
    ambienteLimpo();
    for (const [nome, valor] of Object.entries(OK)) vi.stubEnv(nome, valor);
    expect(getProviderChain("image")).toEqual([]);
  });

  it("sem a válvula, o roteador é o de sempre (nunca aponta para loopback por conta própria)", () => {
    ambienteLimpo();
    vi.stubEnv("SOFIA_IA_SIMULADA", "");
    vi.stubEnv("SOFIA_AMBIENTE_DE_TESTE", "");
    vi.stubEnv("OPENAI_API_KEY", "sk-teste-de-unidade");
    const cadeia = getProviderChain("fast");
    expect(cadeia.some((p) => p.baseURL.startsWith("http://127.0.0.1:4020"))).toBe(false);
  });
});
