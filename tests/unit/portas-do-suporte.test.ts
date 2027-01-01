/**
 * Item 1.165: a sessão aberta pela equipe do Brizu na conta de outra pessoa só passa por porta que decidiu aceitar.
 * Server function: requireSupabaseAuth recusa; quem aceita usa requireSupabaseAuthOuSuporte e está na lista daqui.
 * Rota HTTP: requireApiAuth recusa sempre. No banco, a decisão é de private.brizu_suporte_portas
 * (tests/sql/sessao-de-suporte.sql).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

/** Porta aberta ao suporte e o que ela confere, com a sessão de quem chama, antes de responder. */
const ABERTAS: Record<string, string | null> = {
  getMyRoles: null, // só lê com a sessão: a regra das tabelas já limita
  listScheduleBlocks: null,
  getCancellationPolicy: null,
  getOnboardingState: "is_shop_member",
  getWhatsAppStatus: "is_shop_manager",
  // config PÚBLICA do app da plataforma (App ID/Config ID já no SDK) + booleano de
  // presença do secret; gate is_shop_manager pela sessão, sem chave de serviço
  getMetaEmbeddedSignupConfig: "is_shop_manager",
  listarFeriadosDaLoja: "lojaDaEquipe",
  listConsumptionTemplates: "can_manage_inventory",
  listInventoryItems: "can_manage_inventory",
  // encerra a própria sessão de suporte, achada pelo token
  sairDoSuporte: "brizu_suporte_situacao",
};

const fontes = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => ({
    f: join("src", f).replaceAll("\\", "/"),
    texto: readFileSync(join("src", f), "utf8"),
  }));

/** nome da server function e o código dela, até a exportação seguinte */
function abertasNoCodigo() {
  return fontes.flatMap(({ f, texto }) =>
    [...texto.matchAll(/export const (\w+) = createServerFn/g)].flatMap((m) => {
      const resto = texto.slice(m.index);
      const corpo = resto.slice(0, resto.indexOf("\nexport ", 10) >>> 0);
      return corpo.includes("requireSupabaseAuthOuSuporte") ? [{ f, nome: m[1]!, corpo }] : [];
    }),
  );
}

describe("server functions", () => {
  const abertas = abertasNoCodigo();

  it("só as da lista aceitam a sessão de suporte", () => {
    expect(abertas.map((a) => a.nome).sort()).toEqual(Object.keys(ABERTAS).sort());
    const usos = fontes.filter((x) => x.texto.includes("requireSupabaseAuthOuSuporte"));
    const arquivos = new Set([
      ...abertas.map((a) => a.f),
      "src/integrations/supabase/auth-middleware.ts",
      "src/lib/conta/contexto-da-sessao.server.ts",
    ]);
    expect(usos.map((x) => x.f).filter((f) => !arquivos.has(f))).toEqual([]);
  });

  it.each(abertas)("$nome: a chave de serviço só depois da conferência pela sessão", (a) => {
    const conferencia = ABERTAS[a.nome];
    const chave = a.corpo.search(/supabaseAdmin|client\.server/);
    if (conferencia === null) return expect(chave).toBe(-1);
    const onde = a.corpo.indexOf(conferencia!);
    expect(onde).toBeGreaterThan(-1);
    if (chave !== -1) expect(chave).toBeGreaterThan(onde);
    // o suporte não vê conversa: no banco a política fecha, e aqui a chave de serviço passaria por cima dela
    expect(a.corpo).not.toMatch(
      /whatsapp_(conversations|messages|message_logs|media_pedidos)|sofia_(messages|threads)/,
    );
    // conferir com a chave de serviço não conhece a sessão de suporte: ela veria todos os estabelecimentos
    expect(a.corpo).not.toMatch(/supabaseAdmin\s*\.rpc\("(is_shop_|can_manage)/);
  });
});

/**
 * O que o servidor lê de saúde, conversa e ficha com a chave de serviço, que passa por cima das políticas do banco. Cada
 * arquivo só é alcançado por porta que recusa a sessão de suporte (requireSupabaseAuth ou requireApiAuth) ou que não tem
 * sessão de pessoa. Arquivo novo reprova até alguém olhar quem o chama.
 */
const DADO_DE_SAUDE =
  /"(aesthetic_anamnesis|atendidos_da_ficha|before_after_photos|brizu_observacoes_d[ao]_\w+|ficha_(acessos|config_loja)|brow_\w+|chemical_history|client_consents|client_photos|color_formulas|hair_profiles|lash_\w+|lgpd_pedidos_titular|nail_\w+|procedure_records|protocol_executions|sofia_customer_profiles|brizu_ficha_\w+|brizu_registro_(ler|gravar)|brizu_salvar_ficha|exportar_dados_do_titular)"/;
const LEEM_COM_A_CHAVE: Record<string, string> = {
  "src/lib/atendimento/ficha-pelo-whatsapp.server.ts":
    "mensagem recebida e Sofia: sem sessão de suporte",
  "src/lib/lgpd/exportacao.functions.ts": "baixarMeusDados usa requireSupabaseAuth",
  "src/lib/sofia/sofia-barber.server.ts":
    "a prévia usa requireSupabaseAuth; a fila e a rota interna, segredo",
  "src/lib/sofia/sofia-customer-profile-persistence.server.ts":
    "a conversa com a Sofia, com requireApiAuth",
  "src/lib/sofia/sofia-sales-dashboard.functions.ts":
    "getSofiaSalesDashboard usa requireSupabaseAuth; só somas",
  "src/routes/api/sofia/chat.ts":
    "só casa o NOME brizu_ficha_por_telefone (telefone→id, sem saúde), e é lido como o usuário (buildSupabase do authHeader); o supabaseAdmin do arquivo é plano/auditoria/totais da plataforma, nenhum lê saúde; a rota recusa a sessão de suporte (sessao === 'suporte' → recusaDoSuporte)",
};

describe("ficha de saúde pela chave de serviço", () => {
  const leem = fontes.filter(
    ({ texto }) => DADO_DE_SAUDE.test(texto) && /supabaseAdmin|client\.server/.test(texto),
  );

  it("ATAQUE: nenhuma porta aberta ao suporte está num arquivo que lê ficha com a chave", () => {
    expect(leem.map((x) => x.f).sort()).toEqual(Object.keys(LEEM_COM_A_CHAVE).sort());
    expect(leem.filter((x) => x.texto.includes("requireSupabaseAuthOuSuporte"))).toEqual([]);
  });

  it("ATAQUE: porta aberta ao suporte não importa nenhum deles", () => {
    const modulos = Object.keys(LEEM_COM_A_CHAVE).map((f) =>
      f.replace(/^src\//, "@/").replace(/\.tsx?$/, ""),
    );
    const importam = abertasNoCodigo().filter((a) => modulos.some((m) => a.corpo.includes(m)));
    expect(importam.map((a) => a.nome)).toEqual([]);
  });
});

const estado = vi.hoisted(() => ({ sessao: "viva" as string }));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("https://x.test", { headers: { authorization: "Bearer a.b.c" } }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getClaims: async () => ({
        data: { claims: { sub: "pessoa", session_id: "s-1" } },
        error: null,
      }),
    },
    rpc: async () => ({ data: estado.sessao, error: null }),
  }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

describe("a decisão na entrada", () => {
  const entrar = async (aceita?: "suporte" | "sem-fator") => {
    vi.stubEnv("SUPABASE_URL", "https://banco.test");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_teste");
    const { contextoDaSessao } = await import("@/lib/conta/contexto-da-sessao.server");
    return contextoDaSessao(aceita);
  };

  it("ATAQUE: a sessão de suporte não passa pela porta comum", async () => {
    estado.sessao = "suporte";
    await expect(entrar()).rejects.toThrow("suporte_nao_pode");
    await expect(entrar("suporte")).resolves.toMatchObject({ userId: "pessoa", emSuporte: true });
    estado.sessao = "viva";
    await expect(entrar("suporte")).resolves.toMatchObject({ emSuporte: false });
  });

  it("ATAQUE: encerrada não passa por nenhuma das duas", async () => {
    estado.sessao = "encerrada";
    await expect(entrar()).rejects.toThrow();
    await expect(entrar("suporte")).rejects.toThrow();
  });

  it("a sessão comum passa pelas duas", async () => {
    estado.sessao = "viva";
    await expect(entrar()).resolves.toMatchObject({ userId: "pessoa" });
    await expect(entrar("suporte")).resolves.toMatchObject({ userId: "pessoa" });
  });

  it("ATAQUE: a porta de quem ainda deve o segundo fator não abre para o suporte, nem o contrário", async () => {
    estado.sessao = "suporte";
    await expect(entrar("sem-fator")).rejects.toThrow("suporte_nao_pode");
    estado.sessao = "falta_fator";
    await expect(entrar("suporte")).rejects.toThrow();
    await expect(entrar()).rejects.toThrow();
    await expect(entrar("sem-fator")).resolves.toMatchObject({ faltaFator: true });
  });

  it("ATAQUE: nenhuma rota HTTP atende a sessão de suporte", async () => {
    vi.stubEnv("SUPABASE_URL", "https://banco.test");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_teste");
    const { requireApiAuth } = await import("@/lib/conta/auth-api.server");
    const pedido = () =>
      new Request("https://x.test/api/x", { headers: { authorization: "Bearer a.b.c" } });
    estado.sessao = "suporte";
    await expect(requireApiAuth(pedido())).rejects.toMatchObject({ status: 403 });
    estado.sessao = "viva";
    await expect(requireApiAuth(pedido())).resolves.toMatchObject({ userId: "pessoa" });
  });
});
