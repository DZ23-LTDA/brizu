/**
 * Assistente "Configure seu estabelecimento" por COMPORTAMENTO (correção 11): server
 * functions de configurar-loja.functions.ts e a rota da faxina de fotos,
 * chamadas com o Supabase simulado (mock único). Substitui as asserções de
 * texto de tests/unit/configurar-loja.test.ts sobre esses arquivos.
 *
 * Fronteira: as RPCs do assistente (brizu_assistente_servicos/_equipe/_publicar)
 * são simuladas — aqui se prova o lado do servidor (autorização, argumentos,
 * mensagens, o que volta à tela). O SQL delas (SECURITY INVOKER, dono, lock,
 * rollback de equipe_sem_servico_agendavel, publicação atômica, GRANTs) segue
 * nas asserções de configurar-loja.test.ts; a execução no Postgres é pendência
 * fora do vitest.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  removidos: [] as string[][],
  erroRemover: null as null | { message: string },
  limitado: [] as string[],
  erroOrfas: null as null | { message: string },
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    let middlewares: unknown[] = [];
    const b = {
      middleware: (m: unknown[]) => {
        middlewares = m;
        return b;
      },
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) =>
        Object.assign(
          async (a: { data: unknown; context: unknown }) =>
            h({ data: validar(a.data), context: a.context }),
          { middlewares },
        ),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string) => ({ allowed: !estado.limitado.includes(chave) }),
  getClientIp: () => "127.0.0.1",
  tooManyRequests: () => new Response("rate", { status: 429 }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  aplicarModeloExpediente,
  criarServicosIniciais,
  ligarAgendamentoOnline,
  montarEquipeInicial,
} from "@/lib/loja/configurar-loja.functions";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const DONO = "dono-1";
type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const chamar = (fn: unknown, data: unknown, supabase: unknown, userId = DONO) =>
  (fn as Fn)({ data, context: { supabase, userId } });

function sessaoDoDono(loja: Record<string, unknown> = {}, rpc = {}) {
  return makeSupabaseMock(
    {
      shops: [{ id: LOJA, owner_id: DONO, business_type: "barbearia", ...loja }],
      business_hours: [],
    },
    { gravar: true, rpc },
  );
}

describe("passo de horário", () => {
  // sessão de dono cuja gravação de horário a RLS recusa com 42501 sem nome de
  // política (loja sem escrita); `podeEscrever` é a resposta de dz23_can_write
  function sessaoSemEscrita(podeEscrever: boolean) {
    const chamadasRpc: string[] = [];
    const consulta = {
      select: () => consulta,
      eq: () => consulta,
      maybeSingle: async () => ({
        data: { id: LOJA, owner_id: DONO, business_type: "barbearia" },
        error: null,
      }),
      upsert: async () => ({
        data: null,
        error: {
          code: "42501",
          message: 'new row violates row-level security policy for table "business_hours"',
        },
      }),
    };
    return {
      chamadasRpc,
      from: () => consulta,
      rpc: async (nome: string) => {
        chamadasRpc.push(nome);
        return { data: podeEscrever, error: null };
      },
    };
  }

  it("loja sem escrita: a RLS do horário vira o aviso de modo de leitura", async () => {
    const sb = sessaoSemEscrita(false);
    await expect(
      chamar(aplicarModeloExpediente, { shopId: LOJA, modelo: "ter-sab" }, sb),
    ).rejects.toThrow("O plano precisa ser regularizado pela dona");
    expect(sb.chamadasRpc).toEqual(["dz23_can_write"]);
  });

  it("42501 com escrita liberada: não diz modo de leitura (mensagem do passo)", async () => {
    await expect(
      chamar(aplicarModeloExpediente, { shopId: LOJA, modelo: "ter-sab" }, sessaoSemEscrita(true)),
    ).rejects.toThrow("Não foi possível salvar o horário. Tente de novo.");
  });

  it("o dono grava os 7 dias do modelo, um por dia da semana", async () => {
    const sb = sessaoDoDono();
    await expect(
      chamar(aplicarModeloExpediente, { shopId: LOJA, modelo: "ter-sab" }, sb),
    ).resolves.toEqual({ ok: true });
    const dias = sb.tabelas.business_hours!;
    expect(dias.map((d) => d.weekday).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(dias.every((d) => d.shop_id === LOJA)).toBe(true);
    const gravacoes = sb.chamadas.filter((c) => c.operacao !== "select");
    expect(gravacoes.map((c) => [c.tabela, c.operacao, c.opcoes])).toEqual([
      ["business_hours", "upsert", { onConflict: "shop_id,weekday" }],
    ]);
    // a sessão do dono (RLS) grava; o cliente admin nem é tocado
    expect(estado.admin).toBeNull();
  });

  it("rodar de novo (ou outro modelo) atualiza os mesmos 7 dias, sem duplicar", async () => {
    const sb = sessaoDoDono();
    await chamar(aplicarModeloExpediente, { shopId: LOJA, modelo: "ter-sab" }, sb);
    await chamar(aplicarModeloExpediente, { shopId: LOJA, modelo: "todos-os-dias" }, sb);
    const dias = sb.tabelas.business_hours!;
    expect(dias).toHaveLength(7);
    // todos-os-dias: nenhum dia fechado (o domingo/segunda do ter-sab foi sobrescrito)
    expect(dias.every((d) => d.closed === false)).toBe(true);
  });

  it("loja fora do motor do Brizu (business_type diferente) é recusada, nada gravado", async () => {
    const sb = sessaoDoDono({ business_type: "salao" });
    await expect(
      chamar(aplicarModeloExpediente, { shopId: LOJA, modelo: "ter-sab" }, sb),
    ).rejects.toThrow("Só o dono do estabelecimento pode usar o assistente.");
    expect(sb.tabelas.business_hours).toEqual([]);
  });

  it("quem não é dono é recusado, nada gravado", async () => {
    const sb = sessaoDoDono();
    await expect(
      chamar(aplicarModeloExpediente, { shopId: LOJA, modelo: "ter-sab" }, sb, "outro"),
    ).rejects.toThrow("Só o dono do estabelecimento pode usar o assistente.");
    expect(sb.tabelas.business_hours).toEqual([]);
  });
});

describe("passo dos serviços", () => {
  const SERVICOS = [{ nome: "Corte", duracao: 30, preco: 50 }];
  it("cria pela RPC transacional (sem gravar direto) e devolve quantos criou", async () => {
    const sb = sessaoDoDono({}, { brizu_assistente_servicos: () => 1 });
    expect(await chamar(criarServicosIniciais, { shopId: LOJA, servicos: SERVICOS }, sb)).toEqual({
      ok: true,
      criados: 1,
    });
    expect(sb.chamadasRpc).toEqual([
      { nome: "brizu_assistente_servicos", args: { _shop_id: LOJA, _servicos: SERVICOS } },
    ]);
    expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(estado.admin).toBeNull();
  });

  it("o banco recusa quem não é dono (42501): mensagem do dono", async () => {
    const sb = sessaoDoDono(
      {},
      {
        brizu_assistente_servicos: () => ({
          data: null,
          error: { message: "so_o_dono", code: "42501" },
        }),
      },
    );
    await expect(
      chamar(criarServicosIniciais, { shopId: LOJA, servicos: SERVICOS }, sb, "outro"),
    ).rejects.toThrow("Só o dono do estabelecimento pode usar o assistente.");
  });

  it("entrada inválida é recusada antes da RPC", async () => {
    const sb = sessaoDoDono({}, { brizu_assistente_servicos: () => 1 });
    await expect(
      chamar(
        criarServicosIniciais,
        { shopId: LOJA, servicos: [{ nome: "C", duracao: 1, preco: -1 }] },
        sb,
      ),
    ).rejects.toThrow();
    await expect(
      chamar(criarServicosIniciais, { shopId: LOJA, servicos: [] }, sb),
    ).rejects.toThrow();
    expect(sb.chamadasRpc).toEqual([]);
  });
});

describe("passo da equipe", () => {
  it("equipe sem serviço agendável: a RPC falha por dentro e a tela recebe o motivo", async () => {
    const sb = sessaoDoDono(
      {},
      {
        brizu_assistente_equipe: () => ({
          data: null,
          error: { message: "equipe_sem_servico_agendavel", code: "P0001" },
        }),
      },
    );
    await expect(
      chamar(
        montarEquipeInicial,
        { shopId: LOJA, euAtendo: true, nomeDono: "Ana", outros: [] },
        sb,
      ),
    ).rejects.toThrow("Ninguém ficou ligado aos serviços.");
  });

  it("a decisão de falhar é da RPC: resposta sem vínculos não é recusada depois de gravar", async () => {
    const sb = sessaoDoDono(
      {},
      {
        brizu_assistente_equipe: () => ({ vinculos: 0, nao_criados: ["Bia"] }),
      },
    );
    const r = await chamar(
      montarEquipeInicial,
      { shopId: LOJA, euAtendo: true, nomeDono: "Ana", outros: ["Bia"] },
      sb,
    );
    expect(r).toEqual({
      ok: true,
      avisos: ['Não deu para adicionar "Bia": o plano atual atingiu o limite de profissionais.'],
    });
    expect(sb.chamadasRpc[0]).toEqual({
      nome: "brizu_assistente_equipe",
      args: { _shop_id: LOJA, _eu_atendo: true, _nome_dono: "Ana", _outros: ["Bia"] },
    });
  });

  it("permissão negada pelo banco vira a mensagem do dono", async () => {
    const sb = sessaoDoDono(
      {},
      {
        brizu_assistente_equipe: () => ({
          data: null,
          error: { message: "so_o_dono", code: "42501" },
        }),
      },
    );
    await expect(
      chamar(
        montarEquipeInicial,
        { shopId: LOJA, euAtendo: false, nomeDono: "Ana", outros: [] },
        sb,
      ),
    ).rejects.toThrow("Só o dono do estabelecimento pode usar o assistente.");
  });
});

describe("publicar", () => {
  it("conferir e publicar são a mesma RPC; faltando algo, volta a lista e nada liga", async () => {
    const sb = sessaoDoDono(
      {},
      {
        brizu_assistente_publicar: () => ({ ligado: false, faltando: ["services"] }),
      },
    );
    expect(await chamar(ligarAgendamentoOnline, { shopId: LOJA }, sb)).toEqual({
      ligado: false,
      faltando: ["services"],
    });
    expect(sb.chamadasRpc).toEqual([
      { nome: "brizu_assistente_publicar", args: { _shop_id: LOJA } },
    ]);
    expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });

  it("pronta: ligado", async () => {
    const sb = sessaoDoDono({}, { brizu_assistente_publicar: () => ({ ligado: true }) });
    expect(await chamar(ligarAgendamentoOnline, { shopId: LOJA }, sb)).toEqual({
      ligado: true,
      faltando: [],
    });
  });
});

describe("faxina das fotos do assistente", () => {
  const arq = (n: number) =>
    `${LOJA}/assistente/logo-16b8b789-17de-461b-b6a2-b6e4e5b5e5${10 + n}.webp`;

  function montarFaxina(orfas: string[]) {
    estado.removidos = [];
    estado.erroRemover = null;
    const sb = makeSupabaseMock(
      {
        shops: [{ id: LOJA, logo_url: arq(1), cover_url: null }],
        shop_photos: [{ shop_id: LOJA, storage_path: arq(2) }],
      },
      {
        rpc: {
          brizu_fotos_assistente_orfas: () =>
            estado.erroOrfas ? { data: null, error: estado.erroOrfas } : orfas,
        },
      },
    );
    estado.admin = Object.assign(sb, {
      storage: {
        from: (bucket: string) => ({
          remove: async (caminhos: string[]) => {
            expect(bucket).toBe("shop-assets");
            estado.removidos.push(caminhos);
            return { data: null, error: estado.erroRemover };
          },
        }),
      },
    });
    return sb;
  }

  async function postar(segredo: string | null = "segredo-cron") {
    const { Route } = await import("@/routes/api/public/hooks/faxina-fotos");
    const POST = (
      Route as unknown as {
        options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
      }
    ).options.server.handlers.POST;
    return POST({
      request: new Request("https://brizu.test/api/public/hooks/faxina-fotos", {
        method: "POST",
        headers: segredo === null ? {} : { authorization: `Bearer ${segredo}` },
      }),
    });
  }

  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "segredo-cron");
    estado.limitado = [];
    estado.erroOrfas = null;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    estado.admin = null;
  });

  it("pede ao banco só o que tem mais de 24 h (acima das 12 h da trava de uso)", async () => {
    const sb = montarFaxina([]);
    await postar();
    expect(sb.chamadasRpc[0]).toEqual({
      nome: "brizu_fotos_assistente_orfas",
      args: { _horas: 24, _limite: 500 },
    });
  });

  it("reconfere antes de apagar: logo/capa e galeria em uso ficam; caminho de fora é ignorado", async () => {
    montarFaxina([arq(1), arq(2), arq(3), `${LOJA}/galeria/foto.webp`]);
    const r = await postar();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, apagados: 1, falhas: 0 });
    expect(estado.removidos).toEqual([[arq(3)]]);
  });

  it("sem o segredo certo (ou sem cabeçalho): 401 e nada apagado nem listado", async () => {
    const sb = montarFaxina([arq(3)]);
    expect((await postar("errado")).status).toBe(401);
    expect((await postar(null)).status).toBe(401);
    expect((await postar("")).status).toBe(401);
    expect(estado.removidos).toEqual([]);
    expect(sb.chamadasRpc).toEqual([]);
  });

  it("sem CRON_SECRET configurado: não roda (falha fechada), nem com Bearer vazio", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const sb = montarFaxina([arq(3)]);
    expect((await postar("")).status).toBe(503);
    expect((await postar("undefined")).status).toBe(503);
    expect(estado.removidos).toEqual([]);
    expect(sb.chamadasRpc).toEqual([]);
  });

  it("limite de chamadas estourado: 429 e nada feito", async () => {
    estado.limitado = ["faxina-fotos:global"];
    const sb = montarFaxina([arq(3)]);
    expect((await postar()).status).toBe(429);
    expect(sb.chamadasRpc).toEqual([]);
    expect(estado.removidos).toEqual([]);
  });

  it("falha ao listar as órfãs: 503 (a faxina não conta como feita)", async () => {
    estado.erroOrfas = { message: "permissão" };
    montarFaxina([arq(3)]);
    const r = await postar();
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ ok: false });
    expect(estado.removidos).toEqual([]);
  });

  it("caminho de outra pasta, com travessia ou fora do padrão nunca é apagado", async () => {
    const outra = "9b1f0c2e-4d5a-4b6c-8d7e-0f1a2b3c4d5e";
    montarFaxina([
      `${LOJA}/assistente/../logo-16b8b789-17de-461b-b6a2-b6e4e5b5e513.webp`,
      `${outra}/galeria/logo-16b8b789-17de-461b-b6a2-b6e4e5b5e513.webp`,
      `../${LOJA}/assistente/logo-16b8b789-17de-461b-b6a2-b6e4e5b5e513.webp`,
      `${LOJA}/assistente/qualquer.webp`,
    ]);
    const r = await postar();
    expect(await r.json()).toEqual({ ok: true, apagados: 0, falhas: 0 });
    expect(estado.removidos).toEqual([]);
  });

  it("falha ao apagar: 503 (não conta como faxina feita)", async () => {
    montarFaxina([arq(3)]);
    estado.erroRemover = { message: "storage fora" };
    const r = await postar();
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, falhas: 1 });
  });
});

describe("autenticação exigida", () => {
  it("toda server function do assistente registra o middleware de sessão", async () => {
    const { requireSupabaseAuth } = await import("@/integrations/supabase/auth-middleware");
    for (const [nome, fn] of Object.entries({
      aplicarModeloExpediente,
      criarServicosIniciais,
      montarEquipeInicial,
      ligarAgendamentoOnline,
    })) {
      expect((fn as unknown as { middlewares: unknown[] }).middlewares, nome).toContain(
        requireSupabaseAuth,
      );
    }
  });
});
