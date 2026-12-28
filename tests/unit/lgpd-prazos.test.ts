/**
 * Prazos de retenção da LGPD (F4.2): as server fns de lgpd/prazos e os textos
 * que usam o prazo aprovado. Aqui só a DELEGAÇÃO e a leitura estrita: quem lê
 * ou define é sempre a conta do JWT, a dona da plataforma é conferida antes do
 * banco, a entrada é validada e o erro do banco vira mensagem com log só do
 * código. As regras (só super_admin, nada apaga sem aprovação, salvar igual
 * não revoga) são provadas no banco em tests/sql/lgpd-descarte-apos-prazo.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  respostas: {} as Record<string, unknown>,
  logs: [] as unknown[][],
  superAdmin: true,
  erroDaDona: "Forbidden: super_admin only",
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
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
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!m.superAdmin) throw new Error(m.erroDaDona);
  },
}));

import {
  definirPrazoDeRetencao,
  FALHA_PRAZO,
  lerPrazo,
  lerPrazoAprovado,
  listarPrazosDeRetencao,
  PRAZO_INVALIDO,
  PRAZO_SEM_PERMISSAO,
  prazoDosRegistrosTecnicos,
} from "@/lib/lgpd/prazos.functions";
import {
  duracaoDosRegistros,
  ficaNaAnonimizacao,
  tempoEmMeses,
  textoDoPedido,
} from "@/lib/lgpd/textos-dos-pedidos";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, data: unknown = undefined, userId = "user-1") =>
  (fn as Chamada)({ data, context: { userId, claims: {} } });

const APROVADO = {
  categoria: "registros_tecnicos",
  meses: 60,
  situacao: "aprovado",
  aprovado_em: "2026-12-16T10:00:00Z",
  aprovado_por_email: "dona@brizu.test",
  atualizado_em: "2026-12-16T10:00:00Z",
};
const PROPOSTO = {
  categoria: "pedidos_lgpd_encerrados",
  meses: 60,
  situacao: "proposto",
  aprovado_em: null,
  aprovado_por_email: null,
  atualizado_em: "2026-12-16T09:00:00Z",
};

function banco(respostas: Record<string, unknown>) {
  m.respostas = respostas;
  m.sb = makeSupabaseMock(
    {},
    {
      rpc: Object.fromEntries(Object.keys(respostas).map((n) => [n, () => m.respostas[n]])),
    },
  );
}

const erroDoBanco = (nome: string, code: string) => {
  m.sb = makeSupabaseMock(
    {},
    { rpc: { [nome]: () => ({ data: null, error: { code, message: "dona@brizu.test 60" } }) } },
  );
};

beforeEach(() => {
  m.logs = [];
  m.superAdmin = true;
  m.erroDaDona = "Forbidden: super_admin only";
  banco({
    lgpd_prazos_retencao: [APROVADO, PROPOSTO],
    lgpd_definir_prazo_retencao: { ...PROPOSTO, meses: 36 },
    lgpd_prazo_aprovado: 60,
  });
});

describe("quem lê e define os prazos", () => {
  it("listar e definir levam o ator do JWT; nada do corpo troca o ator", async () => {
    await chamar(listarPrazosDeRetencao);
    await chamar(definirPrazoDeRetencao, {
      categoria: "pedidos_lgpd_encerrados",
      meses: 36,
      aprovar: false,
      _ator_id: "user-2",
    });
    expect(m.sb!.chamadasRpc).toEqual([
      { nome: "lgpd_prazos_retencao", args: { _ator_id: "user-1" } },
      {
        nome: "lgpd_definir_prazo_retencao",
        args: {
          _ator_id: "user-1",
          _categoria: "pedidos_lgpd_encerrados",
          _meses: 36,
          _aprovar: false,
        },
      },
    ]);
  });
  it("sem ser a dona da plataforma, nem chega ao banco", async () => {
    m.superAdmin = false;
    await expect(chamar(listarPrazosDeRetencao)).rejects.toThrow(PRAZO_SEM_PERMISSAO);
    await expect(
      chamar(definirPrazoDeRetencao, {
        categoria: "registros_tecnicos",
        meses: 60,
        aprovar: true,
      }),
    ).rejects.toThrow(PRAZO_SEM_PERMISSAO);
    // a dona sem o segundo fator recebe o pedido do código, não "sem permissão"
    m.erroDaDona = "mfa_required";
    await expect(chamar(listarPrazosDeRetencao)).rejects.toThrow("mfa_required");
    // falha ao conferir (banco fora) não vira "sem permissão"
    m.erroDaDona = "fetch failed";
    await expect(chamar(listarPrazosDeRetencao)).rejects.toThrow(FALHA_PRAZO);
    expect(m.sb!.chamadasRpc).toEqual([]);
  });
  it("o prazo aprovado é lido por qualquer conta logada, só da categoria dos registros", async () => {
    m.superAdmin = false;
    expect(await chamar(prazoDosRegistrosTecnicos)).toBe(60);
    expect(m.sb!.chamadasRpc).toEqual([
      { nome: "lgpd_prazo_aprovado", args: { _categoria: "registros_tecnicos" } },
    ]);
  });
});

describe("entradas do definir", () => {
  it.each([
    { categoria: "registros_tecnicos", meses: 0, aprovar: true },
    { categoria: "registros_tecnicos", meses: 241, aprovar: true },
    { categoria: "registros_tecnicos", meses: 12.5, aprovar: false },
    { categoria: "registros_tecnicos", meses: "60", aprovar: false },
    { categoria: "arquivos_pendentes_falhos", meses: 60, aprovar: false },
    { categoria: "registros_tecnicos", meses: 60 },
  ])("recusa %o sem chamar o banco", async (data) => {
    await expect(chamar(definirPrazoDeRetencao, data)).rejects.toThrow();
    expect(m.sb!.chamadasRpc).toEqual([]);
  });
});

describe("respostas e erros", () => {
  it("listar devolve as linhas lidas estritamente", async () => {
    expect(await chamar(listarPrazosDeRetencao)).toEqual([APROVADO, PROPOSTO]);
  });
  it("resposta fora do formato é erro, nunca prazo inventado", async () => {
    for (const v of [
      null,
      { ...APROVADO, meses: 0 },
      { ...APROVADO, meses: "60" },
      { ...APROVADO, categoria: "outra" },
      { ...APROVADO, situacao: "talvez" },
      { ...APROVADO, aprovado_em: null },
    ]) {
      expect(() => lerPrazo(v)).toThrow(FALHA_PRAZO);
    }
    banco({ lgpd_prazos_retencao: { prazos: [] } });
    await expect(chamar(listarPrazosDeRetencao)).rejects.toThrow(FALHA_PRAZO);
  });
  it("prazo aprovado: null é 'ainda não aprovado'; outro valor é erro", () => {
    expect(lerPrazoAprovado(null)).toBeNull();
    expect(lerPrazoAprovado(18)).toBe(18);
    for (const v of [0, 241, 1.5, "60", undefined, {}]) {
      expect(() => lerPrazoAprovado(v)).toThrow(FALHA_PRAZO);
    }
  });
  it("erro do banco vira mensagem; o log leva só o código", async () => {
    erroDoBanco("lgpd_prazos_retencao", "42501");
    await expect(chamar(listarPrazosDeRetencao)).rejects.toThrow(PRAZO_SEM_PERMISSAO);
    erroDoBanco("lgpd_definir_prazo_retencao", "22023");
    await expect(
      chamar(definirPrazoDeRetencao, { categoria: "registros_tecnicos", meses: 60, aprovar: true }),
    ).rejects.toThrow(PRAZO_INVALIDO);
    erroDoBanco("lgpd_prazo_aprovado", "XX000");
    await expect(chamar(prazoDosRegistrosTecnicos)).rejects.toThrow(FALHA_PRAZO);
    expect(m.logs).toHaveLength(3);
    expect(JSON.stringify(m.logs)).not.toContain("dona@brizu.test");
  });
});

describe("textos com o prazo aprovado", () => {
  it("meses viram anos quando dá conta exata", () => {
    expect(tempoEmMeses(60)).toBe("5 anos");
    expect(tempoEmMeses(12)).toBe("1 ano");
    expect(tempoEmMeses(18)).toBe("18 meses");
    expect(tempoEmMeses(1)).toBe("1 mês");
    expect(duracaoDosRegistros(60)).toBe("por 5 anos");
  });
  it("sem prazo aprovado, o texto não promete número", () => {
    const pedido = {
      id: "p1",
      situacao: "anonimizado" as const,
      pedido_em: "2026-12-01T12:00:00Z",
      prazo_em: "2026-12-16T12:00:00Z",
      respondido_em: "2026-12-10T12:00:00Z",
      motivo_recusa: null,
      pela_plataforma: false,
    };
    const semPrazo = textoDoPedido(pedido, null);
    expect(semPrazo).toContain("ainda está em definição");
    expect(semPrazo).not.toMatch(/\d+ anos/);
    expect(textoDoPedido(pedido, 60)).toContain("por 5 anos");
    expect(ficaNaAnonimizacao(null)[1]).toContain("ainda está em definição");
    expect(ficaNaAnonimizacao(24)[1]).toContain("Ficam por 2 anos");
    expect(textoDoPedido(pedido, "indisponivel")).toContain(
      "não conseguimos mostrar o prazo agora",
    );
    expect(textoDoPedido(pedido, "indisponivel")).not.toMatch(/\d+ anos/);
  });
  it("quem respondeu: a loja ou o Brizu (20261124003480)", () => {
    const pedido = {
      id: "p1",
      situacao: "anonimizado" as const,
      pedido_em: "2026-12-01T12:00:00Z",
      prazo_em: "2026-12-16T12:00:00Z",
      respondido_em: "2026-12-10T12:00:00Z",
      motivo_recusa: null,
      pela_plataforma: false,
    };
    const recusado = {
      ...pedido,
      situacao: "recusado" as const,
      motivo_recusa: "Processo em andamento",
    };
    expect(textoDoPedido(pedido, 60)).toMatch(/^A loja apagou seus dados em [^,]+\. Ficam/);
    expect(textoDoPedido({ ...pedido, pela_plataforma: true }, 60)).toMatch(
      /^O Brizu apagou seus dados em .+, porque ninguém da gestão do estabelecimento tinha acesso\. Ficam/,
    );
    expect(textoDoPedido(recusado, 60)).toMatch(/^A loja recusou em .+: Processo em andamento$/);
    expect(textoDoPedido({ ...recusado, pela_plataforma: true }, 60)).toMatch(
      /^O Brizu recusou em .+: Processo em andamento$/,
    );
  });
});
