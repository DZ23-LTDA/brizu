import { beforeEach, describe, expect, it, vi } from "vitest";

/* Histórico da equipe (1.262): o servidor pergunta em nome de quem está logado, e cada mudança tem a sua frase. */
const m = vi.hoisted(() => ({ rpc: vi.fn(), erro: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar = (d: unknown) => d;
    const b = {
      middleware: () => b,
      validator: (f: typeof validar) => ((validar = f), b),
      handler: (f: (a: unknown) => unknown) => async (a: { data: unknown }) =>
        f({ data: validar(a.data), context: { userId: "quem-esta-logado" } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: m.erro } }));

const { historicoDaEquipe } = await import("@/lib/loja/historico-da-equipe.functions");
const { fraseDaMudanca, quemFez, paginaDoHistorico } =
  await import("@/lib/loja/historico-da-equipe");

const LOJA = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const HORA = "2026-12-27T23:23:14.019732+00:00";
const chamar = (data: unknown) => historicoDaEquipe({ data } as never);
const ana = { quem: "pessoa", nome: "Ana" };
const bia = { quem: "pessoa", nome: "Beatriz" };
const ler = (extra: object) =>
  paginaDoHistorico.parse({
    comecou_em: HORA,
    itens: [{ id: ID, quando: HORA, pessoa: ana, por: bia, de: null, para: null, ...extra }],
    proximo: null,
  }).itens[0]!;

beforeEach(() => {
  m.rpc.mockReset();
  m.erro.mockReset();
});

describe("servidor", () => {
  it("pergunta em nome de quem está logado, e o cursor vai como veio, sem perder os microssegundos", async () => {
    m.rpc.mockResolvedValue({ data: { comecou_em: null, itens: [], proximo: null }, error: null });
    await chamar({ shopId: LOJA, cursor: null, _ator: "outra" });
    expect(m.rpc).toHaveBeenLastCalledWith("brizu_historico_da_equipe", {
      _ator: "quem-esta-logado",
      _shop_id: LOJA,
    });
    await chamar({ shopId: LOJA, cursor: { antes_de: HORA, antes_do_id: ID } });
    expect(m.rpc.mock.lastCall?.[1]).toMatchObject({ _antes_de: HORA, _antes_do_id: ID });
  });

  it("sem permissão devolve null; outra recusa e resposta fora do formato são falha, e o log não leva dado", async () => {
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "sem_permissao_na_loja" },
    });
    expect(await chamar({ shopId: LOJA, cursor: null })).toBeNull();
    for (const resposta of [
      { data: null, error: { code: "42501", message: "permission denied for function x" } },
      { data: null, error: { code: "57014", message: "Ana" } },
      { data: { itens: [{ acao: "inventada", pessoa: ana }] }, error: null },
    ]) {
      m.rpc.mockResolvedValue(resposta);
      await expect(chamar({ shopId: LOJA, cursor: null })).rejects.toThrow(
        "Não foi possível carregar o histórico da equipe.",
      );
    }
    expect(m.erro).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(m.erro.mock.calls)).not.toContain("Ana");
  });

  it("recusa cursor pela metade antes de ir ao banco", async () => {
    await expect(chamar({ shopId: LOJA, cursor: { antes_de: HORA } })).rejects.toThrow();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("frases", () => {
  const excluida = { quem: "conta_excluida" };
  it.each([
    [{ acao: "entrou", para: "reception" }, "Ana entrou como Recepção"],
    [{ acao: "saiu", de: "manager" }, "Ana saiu (era Gerente)"],
    [
      { acao: "papel_mudou", de: "reception", para: "manager" },
      "Ana passou de Recepção para Gerente",
    ],
    [
      { acao: "posse_passou", pessoa: bia, dona_anterior: ana },
      "A posse passou de Ana para Beatriz",
    ],
    [
      { acao: "posse_passou", dona_anterior: { quem: "brizu" } },
      "A posse passou do Brizu para Ana",
    ],
    [
      { acao: "posse_passou", dona_anterior: excluida },
      "A posse passou de pessoa com conta excluída para Ana",
    ],
    [
      { acao: "saiu", de: "reception", pessoa: excluida },
      "Pessoa com conta excluída saiu (era Recepção)",
    ],
    [
      { acao: "entrou", para: "admin", pessoa: { quem: "sem_nome" } },
      "Pessoa sem nome cadastrado entrou como Administrador",
    ],
  ])("%o", (extra, frase) => expect(fraseDaMudanca(ler(extra))).toBe(frase));

  it.each([
    [bia, "Por Beatriz"],
    [{ quem: "propria" }, "Pela própria pessoa"],
    [{ quem: "brizu" }, "Pelo Brizu"],
    [{ quem: "sem_autor" }, "Sem autor identificado"],
    [{ quem: "exclusao" }, "A conta foi excluída"],
    [excluida, "Por alguém com a conta excluída"],
    [{ quem: "sem_nome" }, "Por alguém sem nome cadastrado"],
  ])("quem fez: %o", (por, texto) =>
    expect(quemFez(ler({ acao: "saiu", de: "admin", por }))).toBe(texto),
  );
});
