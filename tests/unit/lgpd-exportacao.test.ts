/**
 * Exportação dos dados do titular (LGPD): a server fn baixarMeusDados.
 * Aqui só a DELEGAÇÃO: o titular é sempre o do JWT (context.userId), nenhuma
 * entrada é aceita, a resposta do banco é lida com cuidado e nada do conteúdo
 * vai para o log. O conteúdo, o limite e o registro são provados executando a
 * função do banco em tests/sql/lgpd-exportacao.sql (npm run test:db-local).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  resposta: null as unknown,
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
vi.mock("@/lib/config/ambiente.server", () => ({ lerAmbiente: () => undefined }));
vi.mock("@/lib/logger", () => ({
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

import { baixarMeusDados, FALHA_EXPORTACAO, lerResposta } from "@/lib/lgpd/exportacao.functions";
import {
  contaSemCadastros,
  minutosDeEspera,
  nomeDoArquivo,
  textoDoArquivo,
} from "@/lib/lgpd/arquivo-do-titular";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (data: unknown = undefined, userId = "user-1") =>
  (baixarMeusDados as unknown as Chamada)({ data, context: { userId } });

const ARQUIVO = {
  sobre: { formato: "brizu-dados-do-titular", versao: 1 },
  conta: { email: "ana@exemplo.com.br", nome: "Ana Conteudo Secreto" },
  fichas: [{ ficha_id: "f1", nome_cadastrado: "Ana Conteudo Secreto" }],
  agendamentos: [],
};

beforeEach(() => {
  m.logs = [];
  m.resposta = { situacao: "ok", arquivo: ARQUIVO };
  m.cabecalhos = {
    authorization: "Bearer jwt-1",
    "x-forwarded-for": "198.51.100.7",
    "user-agent": "Celular/1.0",
  };
  m.sb = makeSupabaseMock({}, { rpc: { exportar_dados_do_titular: () => m.resposta } });
});

describe("baixarMeusDados", () => {
  it("exporta a conta do JWT, com IP e navegador para o registro", async () => {
    const r = (await chamar()) as { resultado: string; arquivo: Record<string, unknown> };
    expect(r.resultado).toBe("ok");
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "exportar_dados_do_titular",
        args: { _user_id: "user-1", _ip: "198.51.100.7", _user_agent: "Celular/1.0" },
      },
    ]);
    expect(r.arquivo.conta).toEqual(ARQUIVO.conta);
    expect((r.arquivo.sobre as Record<string, unknown>).contato_brizu).toBe("contato@brizu.com.br");
  });

  it("ignora qualquer entrada: um id no corpo nunca troca o titular", async () => {
    await chamar({ _user_id: "user-2", userId: "user-2" });
    expect(m.sb!.chamadasRpc).toHaveLength(1);
    expect((m.sb!.chamadasRpc[0]!.args as { _user_id: string })._user_id).toBe("user-1");
  });

  it("sem cabeçalhos de origem, sai sem IP e navegador (não inventa)", async () => {
    m.cabecalhos = { authorization: "Bearer jwt-1" };
    await chamar();
    expect(m.sb!.chamadasRpc[0]!.args).toEqual({ _user_id: "user-1" });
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
