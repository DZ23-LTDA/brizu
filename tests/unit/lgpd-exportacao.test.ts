/**
 * Exportação dos dados do titular (LGPD): a server fn baixarMeusDados.
 * Aqui só a DELEGAÇÃO: o titular é sempre o do JWT (context.userId), nenhuma
 * entrada é aceita, a resposta do banco é lida com cuidado e nada do conteúdo
 * vai para o log. O conteúdo, o limite e o registro são provados executando a
 * função do banco em tests/sql/lgpd-exportacao.sql (npm run test:db-local).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";
import type { Json } from "@/integrations/supabase/types";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  resposta: null as unknown,
  parcial: null as unknown,
  teste: { data: [], error: null } as unknown,
  notas: null as unknown,
  daPessoa: [] as unknown[],
  origem: "https://projeto.supabase.co" as string | undefined,
  logs: [] as unknown[][],
  cabecalhos: {
    authorization: "Bearer jwt-1",
    "x-forwarded-for": "198.51.100.7",
    "user-agent": "Celular/1.0",
  } as Record<string, string>,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: ((d: unknown) => unknown) | null = null;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar ? validar(a.data) : undefined, context: a.context }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("https://brizu.com.br/x", { headers: m.cabecalhos }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (k: string) => (k === "SUPABASE_URL" ? m.origem : undefined),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: {
    error: (...a: unknown[]) => m.logs.push(a),
    warn: (...a: unknown[]) => m.logs.push(a),
    info: (...a: unknown[]) => m.logs.push(a),
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import {
  baixarMeusDados,
  FALHA_EXPORTACAO,
  lerResposta,
  linkSeguro,
  trocarArquivosPorLinks,
  VALIDADE_DO_LINK_SEGUNDOS,
} from "@/lib/lgpd/exportacao.functions";
import {
  contaSemCadastros,
  minutosDeEspera,
  nomeDoArquivo,
  textoDoArquivo,
} from "@/lib/lgpd/arquivo-do-titular";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (data: unknown = undefined, userId = "user-1") =>
  (baixarMeusDados as unknown as Chamada)({
    data,
    context: {
      userId,
      claims: { session_id: "sessao-1" },
      supabase: {
        rpc: async (nome: string, args: unknown) => {
          m.daPessoa.push({ nome, args });
          return m.notas;
        },
      },
    },
  });

const ARQUIVO = {
  sobre: { formato: "brizu-dados-do-titular", versao: 1 },
  conta: { email: "ana@exemplo.com.br", nome: "Ana Conteudo Secreto" },
  fichas: [{ ficha_id: "f1", nome_cadastrado: "Ana Conteudo Secreto" }],
  agendamentos: [],
};

beforeEach(() => {
  m.logs = [];
  m.origem = ORIGEM;
  m.resposta = { situacao: "ok", arquivo: ARQUIVO };
  m.cabecalhos = {
    authorization: "Bearer jwt-1",
    "x-forwarded-for": "198.51.100.7",
    "user-agent": "Celular/1.0",
  };
  m.teste = { data: [], error: null };
  m.parcial = null;
  m.notas = { data: { ok: true, notas: [], downloads: [] }, error: null };
  m.daPessoa = [];
  m.sb = makeSupabaseMock(
    {},
    {
      rpc: {
        brizu_exportar_deste_aparelho: () => m.parcial,
        exportar_dados_do_titular: () => m.resposta,
        brizu_registro_do_teste_gratis: () => m.teste,
      },
    },
  );
});

describe("baixarMeusDados", () => {
  it("exporta a conta do JWT, com IP e navegador para o registro", async () => {
    const r = (await chamar()) as { resultado: string; arquivo: Record<string, unknown> };
    expect(r.resultado).toBe("ok");
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "brizu_exportar_deste_aparelho",
        args: { _user_id: "user-1", _sessao: "sessao-1" },
      },
      { nome: "brizu_registro_do_teste_gratis", args: { _user_id: "user-1" } },
      {
        nome: "exportar_dados_do_titular",
        args: { _user_id: "user-1", _ip: "198.51.100.7", _user_agent: "Celular/1.0" },
      },
    ]);
    expect(r.arquivo.conta).toEqual(ARQUIVO.conta);
    expect((r.arquivo.sobre as Record<string, unknown>).contato_brizu).toBe("contato@brizu.com.br");
  });

  it("aparelho a confirmar leva só a parte dele, e nada mais é lido", async () => {
    m.parcial = { situacao: "ok", arquivo: { sobre: { parcial: true }, agendamentos: [] } };
    const r = (await chamar()) as { resultado: string; arquivo: Record<string, unknown> };
    expect(r.resultado).toBe("ok");
    expect(JSON.stringify(r.arquivo)).not.toContain("Ana Conteudo Secreto");
    expect(m.sb!.chamadasRpc.map((c) => c.nome)).toEqual(["brizu_exportar_deste_aparelho"]);
  });

  it("ignora qualquer entrada: um id no corpo nunca troca o titular", async () => {
    await chamar({ _user_id: "user-2", userId: "user-2" });
    expect(m.sb!.chamadasRpc).toHaveLength(3);
    for (const c of m.sb!.chamadasRpc) {
      expect((c.args as { _user_id: string })._user_id).toBe("user-1");
    }
  });

  it("sem cabeçalhos de origem, sai sem IP e navegador (não inventa)", async () => {
    m.cabecalhos = { authorization: "Bearer jwt-1" };
    await chamar();
    expect(m.sb!.chamadasRpc[2]!.args).toEqual({ _user_id: "user-1" });
  });

  it("diz que existe o registro do teste grátis e até quando, sem o código guardado", async () => {
    m.teste = {
      data: [
        { dado: "email", usado_em: "2026-12-26T10:00:00Z", guardado_ate: "2028-12-26T10:00:00Z" },
      ],
      error: null,
    };
    const r = (await chamar()) as { arquivo: Record<string, unknown> };
    expect(r.arquivo.teste_gratis).toMatchObject({
      registros: [
        {
          feito_com: "seu e-mail confirmado",
          usado_em: "2026-12-26T10:00:00Z",
          guardado_ate: "2028-12-26T10:00:00Z",
        },
      ],
    });
    expect(JSON.stringify(r.arquivo.teste_gratis)).not.toContain("resumo");
  });

  it("registro do teste grátis indisponível: nada sai e o pedido da hora não é gasto", async () => {
    m.teste = { data: null, error: { code: "57014", message: "detalhe interno" } };
    await expect(chamar()).rejects.toThrow(FALHA_EXPORTACAO);
    expect(m.sb!.chamadasRpc).toHaveLength(2);
    expect(JSON.stringify(m.logs)).not.toContain("detalhe interno");
  });

  it("as notas fiscais entram com a sessão da pessoa; sem número, o arquivo diz", async () => {
    const nota = {
      id: "n1",
      estabelecimento: "Estúdio",
      numero: "12",
      emitida_em: "2026-12-26T10:00:00Z",
      dia_do_servico: "2026-12-26",
      valor_centavos: 7200,
      estado: "emitida",
      nome_na_nota: "Ana Souza",
      cpf_ou_cnpj: "52998224725",
    };
    m.notas = {
      data: {
        ok: true,
        notas: [
          nota,
          {
            ...nota,
            numero: null,
            estado: "cancelada",
            nome_na_nota: null,
            cpf_ou_cnpj: null,
          },
        ],
        downloads: ["2026-12-27T10:00:00Z"],
      },
      error: null,
    };
    const r = (await chamar()) as { arquivo: Record<string, unknown> };
    expect(m.daPessoa).toEqual([{ nome: "brizu_minhas_notas", args: { _com_downloads: true } }]);
    expect(r.arquivo.notas_fiscais).toMatchObject({
      notas: [
        {
          loja: "Estúdio",
          numero: "12",
          valor_centavos: 7200,
          situacao: "emitida",
          nome_na_nota: "Ana Souza",
          cpf_ou_cnpj_na_nota: "52998224725",
        },
        {
          numero: "número não disponível",
          situacao: "cancelada",
          nome_na_nota: "não informado",
          cpf_ou_cnpj_na_nota: "não informado",
        },
      ],
      downloads_feitos_por_voce: { quantos: 1, quando: ["2026-12-27T10:00:00Z"] },
    });
  });

  it.each([
    ["erro", { data: null, error: { code: "57014" } }],
    ["recusa", { data: { ok: false, notas: [], downloads: [] }, error: null }],
  ])("notas fiscais com %s: nada sai e o pedido da hora não é gasto", async (_n, notas) => {
    m.notas = notas;
    await expect(chamar()).rejects.toThrow(FALHA_EXPORTACAO);
    expect(m.sb!.chamadasRpc.map((c) => c.nome)).toEqual([
      "brizu_exportar_deste_aparelho",
      "brizu_registro_do_teste_gratis",
    ]);
  });

  it("limite do banco vira tempo de espera, sem arquivo", async () => {
    m.resposta = { situacao: "limite", tentar_em_segundos: 1234 };
    expect(await chamar()).toEqual({ resultado: "limite", tentarEmSegundos: 1234 });
  });

  it("erro do banco: mensagem amigável e log só com o código", async () => {
    m.sb = makeSupabaseMock(
      {},
      {
        rpc: {
          brizu_registro_do_teste_gratis: () => m.teste,
          exportar_dados_do_titular: () => ({
            data: null,
            error: { code: "57014", message: "canceling statement due to statement timeout" },
          }),
        },
      },
    );
    await expect(chamar()).rejects.toThrow(FALHA_EXPORTACAO);
    expect(m.logs).toHaveLength(1);
    expect(JSON.stringify(m.logs)).toContain("57014");
    expect(JSON.stringify(m.logs)).not.toContain("statement timeout");
  });

  it("resposta fora do formato não sai pela metade e o conteúdo não vai ao log", async () => {
    m.resposta = { situacao: "ok", arquivo: { conta: { nome: "Ana Conteudo Secreto" } } };
    await expect(chamar()).rejects.toThrow(FALHA_EXPORTACAO);
    expect(JSON.stringify(m.logs)).not.toContain("Conteudo Secreto");
  });

  it("o caminho feliz não escreve nada no log", async () => {
    await chamar();
    expect(m.logs).toEqual([]);
  });
});

describe("lerResposta", () => {
  it.each([
    null,
    "texto",
    [],
    { situacao: "outra" },
    { situacao: "ok" },
    { situacao: "ok", arquivo: [] },
  ])("recusa %j", (v) => {
    expect(() => lerResposta(v)).toThrow(FALHA_EXPORTACAO);
  });
  it("limite sem tempo válido espera a janela inteira", () => {
    expect(lerResposta({ situacao: "limite", tentar_em_segundos: "x" })).toEqual({
      resultado: "limite",
      tentarEmSegundos: 3600,
    });
  });
});

describe("arquivo no navegador", () => {
  it("nome com a data local", () => {
    expect(nomeDoArquivo(new Date(2026, 0, 5, 23, 59))).toBe("brizu-meus-dados-2026-01-05.json");
  });
  it("texto indentado e terminado em quebra de linha", () => {
    expect(textoDoArquivo({ a: [1] })).toBe('{\n  "a": [\n    1\n  ]\n}\n');
  });
  it("conta sem cadastros", () => {
    expect(contaSemCadastros({ fichas: [], agendamentos: [] })).toBe(true);
    expect(contaSemCadastros({ fichas: [{}], agendamentos: [] })).toBe(false);
    expect(contaSemCadastros({ fichas: [], agendamentos: [{}] })).toBe(false);
  });
  it("minutos de espera", () => {
    expect(minutosDeEspera(1)).toBe("1 minuto");
    expect(minutosDeEspera(60)).toBe("1 minuto");
    expect(minutosDeEspera(61)).toBe("2 minutos");
    expect(minutosDeEspera(3600)).toBe("60 minutos");
  });
});

const ORIGEM = "https://projeto.supabase.co";
const assinado = (c: string, origem = ORIGEM) =>
  `${origem}/storage/v1/object/sign/before-after/${c}?token=t`;
const LOJA = "11111111-2222-4333-8444-555555555555";
const FICHA = "66666666-7777-4888-8999-000000000000";
const OUTRA_FICHA = "66666666-7777-4888-8999-000000000001";
const P = `${LOJA}/${FICHA}`;
const foto = (caminho: string | null, extra: Record<string, unknown> = {}) => ({
  origem: "antes_e_depois",
  loja: "Loja",
  ficha_id: FICHA,
  fase: "before",
  arquivo_interno: caminho === null ? null : { bucket: "before-after", caminho },
  ...extra,
});

describe("trocarArquivosPorLinks (fotos do formato 2)", () => {
  const agora = new Date("2026-12-15T12:00:00.000Z");

  it("troca o caminho por link de 24 h e nunca entrega o caminho", async () => {
    const pedidos: string[][] = [];
    const r = await trocarArquivosPorLinks(
      { fotos: [foto(`${P}/a.webp`)] },
      async (c) => {
        pedidos.push(c);
        return c.map((x) => assinado(x));
      },
      ORIGEM,
      agora,
    );
    expect(pedidos).toEqual([[`${P}/a.webp`]]);
    const f = (r.fotos as Record<string, unknown>[])[0]!;
    expect(f.link).toBe(assinado(`${P}/a.webp`));
    expect(f.link_expira_em).toBe("2026-12-16T12:00:00.000Z");
    expect(VALIDADE_DO_LINK_SEGUNDOS).toBe(86400);
    expect(JSON.stringify(r)).not.toContain("arquivo_interno");
  });

  it.each([
    ["sobe de pasta", `${P}/../outra/x.webp`],
    ["pasta de outra ficha da mesma loja", `${LOJA}/${OUTRA_FICHA}/x.webp`],
    ["só a pasta da loja", `${LOJA}/x.webp`],
    ["só a pasta da ficha, sem arquivo", `${P}/`],
    ["barra dupla", `${P}//x.webp`],
    ["subida codificada", `${P}/%2e%2e/x.webp`],
    ["barra invertida", `${P}/a\\x.webp`],
    ["espaço", `${P}/a b.webp`],
    ["sem pasta de loja", "x.webp"],
    ["pasta que não é uuid", "loja/x.webp"],
  ])("caminho inválido (%s) não é assinado e recebe aviso", async (_n, caminho) => {
    const assinar = vi.fn(async (c: string[]) => c.map(() => "https://x.invalid/a"));
    const r = await trocarArquivosPorLinks({ fotos: [foto(caminho)] }, assinar, ORIGEM, agora);
    expect(assinar).not.toHaveBeenCalled();
    const f = (r.fotos as Record<string, unknown>[])[0]!;
    expect(f.link).toBeUndefined();
    expect(String(f.arquivo)).toContain("peça a foto à loja");
    expect(JSON.stringify(r)).not.toContain(caminho);
  });

  it("bucket diferente do de antes e depois não é assinado", async () => {
    const assinar = vi.fn(async (c: string[]) => c.map(() => "https://x.invalid/a"));
    const r = await trocarArquivosPorLinks(
      {
        fotos: [
          {
            origem: "antes_e_depois",
            arquivo_interno: { bucket: "fotos-clientes", caminho: `${P}/a.webp` },
          },
        ],
      },
      assinar,
      ORIGEM,
      agora,
    );
    expect(assinar).not.toHaveBeenCalled();
    expect(JSON.stringify(r)).not.toContain("a.webp");
  });

  it("trava final: caminho interno aninhado numa foto derruba a exportação, sem log do caminho", async () => {
    const aninhada = {
      origem: "antes_e_depois",
      ficha_id: FICHA,
      detalhe: {
        versoes: [{ arquivo_interno: { bucket: "before-after", caminho: `${P}/escondida.webp` } }],
      },
    };
    await expect(
      trocarArquivosPorLinks(
        { fotos: [aninhada] },
        async (c) => c.map((x) => assinado(x)),
        ORIGEM,
        agora,
      ),
    ).rejects.toThrow(FALHA_EXPORTACAO);
    expect(JSON.stringify(m.logs)).not.toContain("escondida.webp");
  });

  it("foto com JSON muito aninhado: falha controlada, sem estourar a pilha", async () => {
    let fundo: Json = { fim: true };
    for (let i = 0; i < 200_000; i += 1) fundo = { d: fundo };
    await expect(
      trocarArquivosPorLinks(
        { fotos: [{ origem: "ficha", x: fundo }] },
        async () => [],
        ORIGEM,
        agora,
      ),
    ).rejects.toThrow(FALHA_EXPORTACAO);
  });

  it.each([
    ["array largo", () => ({ origem: "ficha", x: Array.from({ length: 1_000_000 }, () => 1) })],
    [
      "objeto largo",
      () => ({
        origem: "ficha",
        x: Object.fromEntries(Array.from({ length: 200_000 }, (_, i) => [`k${i}`, i])),
      }),
    ],
  ])(
    "foto com %s: falha controlada no teto, sem RangeError",
    async (_n, montar) => {
      await expect(
        trocarArquivosPorLinks({ fotos: [montar()] }, async () => [], ORIGEM, agora),
      ).rejects.toThrow(FALHA_EXPORTACAO);
    },
    30_000,
  ); // monta e varre 1 milhão de itens ou 200 mil chaves (o tamanho é o que se prova): até 1,8 s sozinho no brizu-unit e mais de 5 s com a máquina ocupada

  it("foto rasa comum passa pela trava", async () => {
    const rasa = { origem: "ficha", legenda: "x", tipo: "reference", arquivo: "peça à loja" };
    const r = await trocarArquivosPorLinks({ fotos: [rasa] }, async () => [], ORIGEM, agora);
    expect(r.fotos).toEqual([rasa]);
  });

  it("trava final pela server fn: o titular recebe o erro, não o caminho", async () => {
    m.resposta = {
      situacao: "ok",
      arquivo: {
        ...ARQUIVO,
        fotos: [{ origem: "ficha", x: { arquivo_interno: { caminho: `${P}/escondida.webp` } } }],
      },
    };
    await expect(chamar()).rejects.toThrow(FALHA_EXPORTACAO);
  });

  it('um "arquivo_interno" fora das fotos (campo livre) não derruba a exportação', async () => {
    const r = await trocarArquivosPorLinks(
      { conta: { preferencias_de_aviso: { arquivo_interno: "texto" } }, fotos: [] },
      async () => [],
      ORIGEM,
      agora,
    );
    expect(r.conta).toEqual({ preferencias_de_aviso: { arquivo_interno: "texto" } });
  });

  it("foto fora da pasta da loja (banco mandou null) avisa sem link", async () => {
    const r = await trocarArquivosPorLinks({ fotos: [foto(null)] }, async () => [], ORIGEM, agora);
    const f = (r.fotos as Record<string, unknown>[])[0]!;
    expect(f).not.toHaveProperty("arquivo_interno");
    expect(String(f.arquivo)).toContain("não está guardado na pasta da loja");
  });

  it("falha ao assinar: o arquivo sai, cada foto com aviso, e o caminho não vai ao log", async () => {
    const r = await trocarArquivosPorLinks(
      { conta: { email: "a@b" }, fotos: [foto(`${P}/segredo.webp`)] },
      async () => {
        throw new Error(`falhou ${LOJA}/segredo.webp`);
      },
      ORIGEM,
      agora,
    );
    expect(r.conta).toEqual({ email: "a@b" });
    expect(String((r.fotos as Record<string, unknown>[])[0]!.arquivo)).toContain(
      "Gere um arquivo novo",
    );
    expect(JSON.stringify(r)).not.toContain("segredo.webp");
    expect(JSON.stringify(m.logs)).not.toContain("segredo.webp");
  });

  it("link que não é https (ou ausente) não é aceito", async () => {
    const r = await trocarArquivosPorLinks(
      { fotos: [foto(`${P}/a.webp`), foto(`${P}/b.webp`)] },
      async () => ["http://storage.brizu.com.br/a?token=t", null],
      ORIGEM,
      agora,
    );
    for (const f of r.fotos as Record<string, unknown>[]) {
      expect(f.link).toBeUndefined();
      expect(String(f.arquivo)).toContain("Gere um arquivo novo");
    }
    expect(JSON.stringify(m.logs)).toContain("recusados");
    expect(JSON.stringify(m.logs)).not.toContain("a.webp");
  });

  it("foto da ficha (sem arquivo_interno) e formato 1 (sem fotos) passam iguais", async () => {
    const daFicha = { origem: "ficha", legenda: "x", arquivo: "peça à loja" };
    const r = await trocarArquivosPorLinks({ fotos: [daFicha] }, async () => [], ORIGEM, agora);
    expect(r.fotos).toEqual([daFicha]);
    const v1 = { sobre: { versao: 1 }, fichas: [] };
    expect(await trocarArquivosPorLinks(v1, async () => [], ORIGEM, agora)).toBe(v1);
  });

  it("baixarMeusDados assina pelo bucket privado com validade de 24 h", async () => {
    m.resposta = { situacao: "ok", arquivo: { ...ARQUIVO, fotos: [foto(`${P}/a.webp`)] } };
    const chamadas: unknown[][] = [];
    (m.sb as unknown as Record<string, unknown>).storage = {
      from: (bucket: string) => ({
        createSignedUrls: async (caminhos: string[], validade: number) => {
          chamadas.push([bucket, caminhos, validade]);
          return {
            data: caminhos.map((p) => ({
              path: p,
              signedUrl: assinado(p),
              error: null,
            })),
            error: null,
          };
        },
      }),
    };
    const r = (await chamar()) as { arquivo: Record<string, unknown> };
    expect(chamadas).toEqual([["before-after", [`${P}/a.webp`], 86400]]);
    const f = (r.arquivo.fotos as Record<string, unknown>[])[0]!;
    expect(f.link).toBe(assinado(`${P}/a.webp`));
    expect(f).not.toHaveProperty("arquivo_interno");
  });

  it("assina em lotes de 100: o lote que falha deixa só as fotos dele sem link", async () => {
    const fotos = Array.from({ length: 150 }, (_, i) => foto(`${P}/f${i}.webp`));
    m.resposta = { situacao: "ok", arquivo: { ...ARQUIVO, fotos } };
    const tamanhos: number[] = [];
    (m.sb as unknown as Record<string, unknown>).storage = {
      from: () => ({
        createSignedUrls: async (caminhos: string[]) => {
          tamanhos.push(caminhos.length);
          if (tamanhos.length === 2) return { data: null, error: { message: "falhou" } };
          return {
            data: caminhos.map((p) => ({
              path: p,
              signedUrl: assinado(p),
              error: null,
            })),
            error: null,
          };
        },
      }),
    };
    const r = (await chamar()) as { arquivo: Record<string, unknown> };
    expect(tamanhos).toEqual([100, 50]);
    const saida = r.arquivo.fotos as Record<string, unknown>[];
    expect(saida.filter((f) => typeof f.link === "string")).toHaveLength(100);
    expect(saida.filter((f) => String(f.arquivo).includes("Gere um arquivo novo"))).toHaveLength(
      50,
    );
  });
});

describe("linkSeguro", () => {
  const C = `${P}/a.webp`;
  it.each([
    ["link do próprio projeto para este caminho", assinado(C), true],
    ["host de terceiro", assinado(C, "https://atacante.example"), false],
    ["outro caminho", assinado(`${P}/b.webp`), false],
    ["outro bucket", `${ORIGEM}/storage/v1/object/sign/fotos-clientes/${C}?token=t`, false],
    ["sem token", `${ORIGEM}/storage/v1/object/sign/before-after/${C}`, false],
    ["com credencial na URL", assinado(C).replace("https://", "https://u:s@"), false],
    ["http fora do PC", assinado(C, "http://projeto.supabase.co"), false],
    ["javascript", "javascript:alert(1)", false],
  ])("%s", (_n, link, esperado) => {
    expect(linkSeguro(link, ORIGEM, C)).toBe(esperado);
  });
  it("Supabase com subpasta na base: o caminho de assinatura vem depois dela", () => {
    const base = "https://dominio.example/supabase";
    expect(linkSeguro(assinado(C, base), base, C)).toBe(true);
    expect(linkSeguro(assinado(C, "https://dominio.example"), base, C)).toBe(false);
  });
  it("http só quando o Supabase configurado é o do PC", () => {
    const pc = "http://localhost:54321";
    expect(linkSeguro(assinado(C, pc), pc, C)).toBe(true);
    expect(linkSeguro(assinado(C, "http://outro.example"), "http://outro.example", C)).toBe(false);
  });
  it("não string não é link", () => {
    expect(linkSeguro(null, ORIGEM, C)).toBe(false);
  });
});

describe("sem SUPABASE_URL configurado", () => {
  it("nenhuma foto ganha link e nada é assinado", async () => {
    const assinar = vi.fn(async (c: string[]) => c.map((x) => assinado(x)));
    const r = await trocarArquivosPorLinks({ fotos: [foto(`${P}/a.webp`)] }, assinar, undefined);
    expect(assinar).not.toHaveBeenCalled();
    expect(String((r.fotos as Record<string, unknown>[])[0]!.arquivo)).toContain(
      "Gere um arquivo novo",
    );
  });
});
