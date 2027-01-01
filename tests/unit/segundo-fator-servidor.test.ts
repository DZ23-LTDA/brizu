/**
 * Segundo fator no servidor (20261124003414 e 20261124003415): o que cada função pede ao banco, quem ela deixa passar e o que
 * responde. As regras de quem pode o quê são do banco: tests/sql/segundo-fator-no-login.sql e codigos-de-recuperacao.sql.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rpc: {} as Record<string, { data?: unknown; error?: { code?: string; message?: string } | null }>,
  chamadas: [] as Array<[string, Record<string, unknown>]>,
  tentativa: "pode" as string | null,
  tentativas: [] as Array<Record<string, unknown>>,
  emails: [] as Array<{ to: string; subject: string; text: string }>,
  emailOk: true,
  limite: true as boolean | "falha",
  conferencia: "valido",
  envio: "enviado",
  pushes: [] as string[],
  whats: [] as Array<[string, string, string]>,
  whatsFora: false,
  instancia: "otp-brizu" as string | undefined,
  telefone: { phone: "5511933354701", phone_confirmed_at: "2026-01-01" } as object,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    let mws: unknown[] = [];
    const b = {
      middleware: (lista: unknown[]) => ((mws = lista), b),
      validator: (v: (d: unknown) => unknown) => ((validar = v), b),
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) =>
        Object.assign(
          async (a: { data?: unknown; context: unknown }) =>
            h({ data: validar(a.data), context: a.context }),
          { middlewares: mws },
        ),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: "completa",
  requireSessaoNaEntrada: "na-entrada",
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_tentativa_do_fator") {
        m.tentativas.push(args);
        return m.tentativa === null
          ? { data: null, error: { code: "57014" } }
          : { data: m.tentativa, error: null };
      }
      m.chamadas.push([nome, args]);
      return { data: null, error: null, ...m.rpc[nome] };
    },
    auth: {
      admin: {
        getUserById: async () => ({
          data: {
            user: {
              email: "dona@exemplo.com",
              email_confirmed_at: "2026-01-01",
              ...m.telefone,
            },
          },
        }),
      },
    },
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("https://x.test"),
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  getClientIp: () => "203.0.113.7",
  checkRateLimit: async () => {
    if (m.limite === "falha") throw new Error("banco fora");
    return { allowed: m.limite };
  },
}));
vi.mock("@/lib/conta/passkeys-codigo.server", () => ({
  enviarCodigoDaPasskey: async () => m.envio,
  conferirCodigoDaPasskey: async () => m.conferencia,
}));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: async (conta: string) => void m.pushes.push(conta),
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  sendText: async (...a: [string, string, string]) => {
    if (m.whatsFora) throw new Error("fora");
    m.whats.push(a);
  },
}));
vi.mock("@/lib/config/ambiente.server", async (original) => ({
  ...(await original<object>()),
  lerAmbiente: (nome: string) => (nome === "OTP_WA_INSTANCE" ? m.instancia : undefined),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (e: { to: string; subject: string; text: string }) => {
    if (m.emailOk) m.emails.push(e);
    return m.emailOk ? { ok: true } : { ok: false, error: "fora" };
  },
}));
vi.mock("@/lib/conta/codigo-com-segredo.server", () => ({
  novoCodigo: () => "482913",
  resumoDoCodigo: async (codigo: string, contexto: string) => `resumo(${contexto}|${codigo})`,
}));

import * as fator from "@/lib/conta/segundo-fator.functions";
import {
  limparCodigoDeRecuperacao,
  montarAvisoDoSegundoFator,
  montarEmailDoSegundoFator,
  novoCodigoDeRecuperacao,
} from "@/lib/conta/segundo-fator.server";

const agora = () => Math.floor(Date.now() / 1000);
const ctx = (extra: Record<string, unknown> = {}, haSegundos = 60) => ({
  userId: "user-1",
  claims: {
    session_id: "sessao-1",
    email: "dona@exemplo.com",
    amr: [{ method: "password", timestamp: agora() - haSegundos }],
  },
  ...extra,
});
const chamar = (fn: unknown, data?: unknown, context: unknown = ctx()) =>
  (fn as (a: unknown) => Promise<Record<string, unknown>>)({ data, context });
const pedidas = () => m.chamadas.map(([nome]) => nome);

beforeEach(() => {
  m.rpc = {};
  m.chamadas = [];
  m.tentativa = "pode";
  m.tentativas = [];
  m.emails = [];
  m.emailOk = true;
  m.limite = true;
  m.conferencia = "valido";
  m.envio = "enviado";
  m.pushes = [];
  m.whats = [];
  m.whatsFora = false;
  m.instancia = "otp-brizu";
  m.telefone = { phone: "5511933354701", phone_confirmed_at: "2026-01-01" };
});

describe("quem chega a cada função", () => {
  it("só as da entrada aceitam a sessão que ainda deve o segundo fator", () => {
    const abertas = Object.entries(fator)
      .filter(([, f]) => (f as { middlewares?: unknown[] }).middlewares?.includes("na-entrada"))
      .map(([nome]) => nome)
      .sort();
    expect(abertas).toEqual([
      "entrarComCodigoDeRecuperacao",
      "entrarComCodigoDoEmail",
      "minhaSaidaDoFator",
      "pedirCodigoDaSaida",
      "pedirCodigoDoSegundoFator",
      "sairSemOAplicativo",
      "situacaoDaEntrada",
    ]);
  });
});

describe("a tela da entrada", () => {
  it("quem não deve nada segue sem consulta; quem deve recebe o tipo e o e-mail mascarado", async () => {
    expect(await chamar(fator.situacaoDaEntrada, undefined, ctx({ faltaFator: false }))).toEqual({
      falta: false,
    });
    expect(m.chamadas).toEqual([]);
    m.rpc.brizu_segundo_fator_da_conta = { data: "email" };
    expect(await chamar(fator.situacaoDaEntrada, undefined, ctx({ faltaFator: true }))).toEqual({
      falta: true,
      fator: "email",
      email: "do***@exemplo.com",
    });
  });
});

describe("código por e-mail", () => {
  it("manda ao endereço do Auth; ao banco vai só o resumo, preso à sessão", async () => {
    m.rpc.brizu_pedir_codigo_do_segundo_fator = { data: "enviar" };
    expect(await chamar(fator.pedirCodigoDoSegundoFator)).toEqual({ ok: true });
    expect(m.chamadas[0]![1]._codigo_hash).toBe("resumo(segundo-fator:sessao-1|482913)");
    expect(m.emails).toEqual([expect.objectContaining({ to: "dona@exemplo.com" })]);
    expect(m.emails[0]!.subject).not.toContain("482913");
  });

  it.each([
    ["pedido repetido", "aguarde", /Espere um minuto/],
    ["quem usa o aplicativo não ganha o atalho do e-mail", "nao_se_aplica", /não usa o código/],
  ])("%s: nada é enviado", async (_n, situacao, frase) => {
    m.rpc.brizu_pedir_codigo_do_segundo_fator = { data: situacao };
    const r = await chamar(fator.pedirCodigoDoSegundoFator);
    expect(r).toMatchObject({ ok: false, mensagem: expect.stringMatching(frase) });
    expect(m.emails).toEqual([]);
  });

  it("e-mail que não sai é dito; contador fora do ar fecha a porta", async () => {
    m.rpc.brizu_pedir_codigo_do_segundo_fator = { data: "enviar" };
    m.emailOk = false;
    expect(await chamar(fator.pedirCodigoDoSegundoFator)).toMatchObject({ ok: false });
    m.chamadas = [];
    m.tentativa = null;
    expect(await chamar(fator.pedirCodigoDoSegundoFator)).toEqual({
      ok: false,
      mensagem: "Não foi possível agora. Tente de novo.",
    });
    expect(m.chamadas).toEqual([]);
  });

  it("entrar não liga nada; código errado é recusado", async () => {
    m.rpc.brizu_conferir_codigo_do_segundo_fator = { data: true };
    expect(await chamar(fator.entrarComCodigoDoEmail, { codigo: "482913" })).toEqual({ ok: true });
    expect(m.chamadas[0]![1]).toMatchObject({ _sessao: "sessao-1", _ligar: false });
    m.rpc.brizu_conferir_codigo_do_segundo_fator = { data: false };
    expect(await chamar(fator.entrarComCodigoDoEmail, { codigo: "000000" })).toMatchObject({
      ok: false,
    });
    await expect(chamar(fator.entrarComCodigoDoEmail, { codigo: "12" })).rejects.toThrow();
  });

  it("ligar avisa por e-mail", async () => {
    m.rpc.brizu_conferir_codigo_do_segundo_fator = { data: true };
    expect(await chamar(fator.ligarCodigoPorEmail, { codigo: "482913" })).toEqual({ ok: true });
    expect(m.chamadas[0]![1]._ligar).toBe(true);
    expect(m.emails[0]!.subject).toContain("foi ligado");
  });

  it("desligar avisa; na troca pelo aplicativo, não diz que desligou", async () => {
    m.rpc.brizu_desligar_codigo_por_email = { data: true };
    m.rpc.brizu_segundo_fator_da_conta = { data: "nenhum" };
    expect(await chamar(fator.desligarCodigoPorEmail)).toEqual({ ok: true });
    expect(m.emails[0]!.subject).toContain("foi desligado");
    m.emails = [];
    m.rpc.brizu_segundo_fator_da_conta = { data: "aplicativo" };
    await chamar(fator.desligarCodigoPorEmail);
    expect(m.emails).toEqual([]);
  });
});

describe("desligar o código por e-mail com login recente, sem conferência nova", () => {
  it("o banco recusa: pede a confirmação, e ninguém é avisado de que desligou", async () => {
    m.rpc.brizu_desligar_codigo_por_email = { error: { message: "falta_segundo_fator" } };
    expect(await chamar(fator.desligarCodigoPorEmail)).toMatchObject({
      ok: false,
      confirmar: true,
    });
    expect(m.emails).toEqual([]);
  });
});

describe("tentativas do segundo fator (20261124003577)", () => {
  const PORTAS: Array<[string, unknown, unknown]> = [
    ["pedir", fator.pedirCodigoDoSegundoFator, undefined],
    ["conferir", fator.entrarComCodigoDoEmail, { codigo: "482913" }],
    ["conferir", fator.ligarCodigoPorEmail, { codigo: "482913" }],
    ["recuperar", fator.entrarComCodigoDeRecuperacao, { codigo: "K7QF-9M2X-RT4H" }],
    ["saida", fator.pedirCodigoDaSaida, undefined],
    ["saida-conferir", fator.sairSemOAplicativo, { codigo: "482913" }],
    ["saida-conferir", fator.cancelarSaidaDoFator, { codigo: "482913" }],
  ];

  it.each(PORTAS)(
    "%s: o banco conta pela sessão e pelo IP, antes de tudo",
    async (acao, fn, data) => {
      m.tentativa = "use_o_email";
      expect(await chamar(fn, data)).toMatchObject({
        ok: false,
        mensagem: expect.stringMatching(/Entre pelo link enviado ao seu e-mail/),
      });
      expect(m.tentativas).toEqual([
        { _user_id: "user-1", _sessao: "sessao-1", _acao: acao, _ip: "203.0.113.7" },
      ]);
      expect(m.chamadas).toEqual([]);
      expect(m.emails).toEqual([]);
    },
  );

  it("limite só pela conta, nesta tela, apenas onde a sessão já passou pelo fator", () => {
    const codigo = readFileSync("src/lib/conta/segundo-fator.functions.ts", "utf8");
    expect(codigo.match(/dentroDoLimite\(`[^`]*`/g)).toEqual([
      "dentroDoLimite(`segundo-fator:gerar:${context.userId}`",
    ]);
  });
});

describe("mexer no segundo fator pede entrada recente", () => {
  it.each([
    ["ligarCodigoPorEmail", fator.ligarCodigoPorEmail, { codigo: "482913" }],
    ["desligarCodigoPorEmail", fator.desligarCodigoPorEmail, undefined],
    ["gerarMeusCodigosDeRecuperacao", fator.gerarMeusCodigosDeRecuperacao, undefined],
  ])("%s", async (_n, fn, data) => {
    expect(await chamar(fn, data, ctx({}, 16 * 60))).toMatchObject({ entrarDeNovo: true });
    expect(m.chamadas).toEqual([]);
  });
});

describe("códigos de recuperação", () => {
  it("dez diferentes, sem letra que confunde; o banco recebe só os resumos", async () => {
    m.rpc.brizu_gravar_codigos_de_recuperacao = { data: true };
    const r = await chamar(fator.gerarMeusCodigosDeRecuperacao);
    const codigos = r.codigos as string[];
    expect(new Set(codigos).size).toBe(10);
    for (const c of codigos) expect(c).toMatch(/^([2-9A-HJKMNP-Z]{4}-){2}[2-9A-HJKMNP-Z]{4}$/);
    const hashes = m.chamadas[0]![1]._hashes as string[];
    expect(hashes).toHaveLength(10);
    expect(hashes[0]).toBe(`resumo(recuperacao:user-1|${codigos[0]!.replaceAll("-", "")})`);
    expect(m.emails[0]!.text).not.toContain(codigos[0]);
  });

  it("sem segundo fator ligado não gera", async () => {
    m.rpc.brizu_gravar_codigos_de_recuperacao = { data: false };
    expect(await chamar(fator.gerarMeusCodigosDeRecuperacao)).toMatchObject({ ok: false });
    expect(m.emails).toEqual([]);
  });

  it("usar entra, avisa e NÃO desliga o aplicativo; sobra zero ainda é sucesso", async () => {
    m.rpc.brizu_usar_codigo_de_recuperacao = { data: 0 };
    const r = await chamar(fator.entrarComCodigoDeRecuperacao, { codigo: "k7qf 9m2x-rt4h" });
    expect(r).toEqual({ ok: true, restantes: 0 });
    expect(m.chamadas[0]![1]._codigo_hash).toBe("resumo(recuperacao:user-1|K7QF9M2XRT4H)");
    expect(pedidas()).toEqual(["brizu_usar_codigo_de_recuperacao"]);
    expect(m.emails[0]!.subject).toContain("foi usado");
  });

  it("código gasto ou torto é recusado sem aviso; o torto nem chega ao banco", async () => {
    m.rpc.brizu_usar_codigo_de_recuperacao = { data: null };
    const gasto = await chamar(fator.entrarComCodigoDeRecuperacao, { codigo: "K7QF-9M2X-RT4H" });
    m.chamadas = [];
    const torto = await chamar(fator.entrarComCodigoDeRecuperacao, { codigo: "123" });
    expect(gasto).toMatchObject({ ok: false });
    expect(torto).toEqual(gasto);
    expect(m.chamadas).toEqual([]);
    expect(m.emails).toEqual([]);
  });

  it("perdi o aparelho: só quando o banco aceita, e com aviso", async () => {
    m.rpc.brizu_desligar_segundo_fator_perdido = { data: false };
    expect(await chamar(fator.desligarFatorPerdido)).toMatchObject({ ok: false });
    expect(m.emails).toEqual([]);
    m.rpc.brizu_desligar_segundo_fator_perdido = { data: true };
    expect(await chamar(fator.desligarFatorPerdido)).toEqual({ ok: true });
    expect(m.emails[0]!.subject).toContain("desligado");
  });

  it("forma do código", () => {
    expect(limparCodigoDeRecuperacao(novoCodigoDeRecuperacao())).toHaveLength(12);
    expect(limparCodigoDeRecuperacao("curto")).toBeNull();
  });
});

it("os e-mails dizem o que fazer se não foi a pessoa", () => {
  expect(montarEmailDoSegundoFator("482913").text).toContain("troque-a");
  const aviso = montarAvisoDoSegundoFator("fator_desligado", "https://brizu.com.br");
  expect(aviso.text).toContain("https://brizu.com.br/reset-password");
});

describe("entrar sem o aplicativo (20261124003538)", () => {
  const LIBERA = "2027-01-04T15:00:00Z";
  const sair = () => chamar(fator.sairSemOAplicativo, { codigo: "482913" });

  it("código só para quem pode usar a saída, e com limite", async () => {
    m.rpc.brizu_saida_do_segundo_fator = { data: { serve: false, pedido: null } };
    expect(await chamar(fator.pedirCodigoDaSaida)).toMatchObject({ ok: false });
    m.rpc.brizu_saida_do_segundo_fator = { data: { serve: true, pedido: null } };
    expect(await chamar(fator.pedirCodigoDaSaida)).toEqual({ ok: true });
    m.envio = "falha";
    expect(await chamar(fator.pedirCodigoDaSaida)).toMatchObject({ ok: false });
    m.tentativa = "aguarde";
    expect(await chamar(fator.pedirCodigoDaSaida)).toMatchObject({ ok: false });
  });

  it("sem o código certo nada chega ao banco", async () => {
    for (const r of ["invalido", "limite", "falha"]) {
      m.conferencia = r;
      expect(await sair()).toMatchObject({ ok: false });
      expect(await chamar(fator.cancelarSaidaDoFator, { codigo: "482913" })).toMatchObject({
        ok: false,
      });
    }
    m.conferencia = "valido";
    m.tentativa = "aguarde";
    expect(await sair()).toMatchObject({ ok: false });
    expect(m.chamadas).toEqual([]);
  });

  it("primeiro pedido avisa os aparelhos; repetir não avisa de novo", async () => {
    m.rpc.brizu_concluir_saida_do_segundo_fator = { data: false };
    m.rpc.brizu_pedir_saida_do_segundo_fator = { data: { libera_em: LIBERA, novo: true } };
    expect(await sair()).toEqual({ ok: true, entrou: false, libera_em: LIBERA });
    expect(m.pushes).toEqual(["user-1"]);
    expect(m.whats).toEqual([
      ["otp-brizu", "5511933354701", expect.stringContaining("Cancelar o pedido")],
    ]);
    m.rpc.brizu_pedir_saida_do_segundo_fator = { data: { libera_em: LIBERA, novo: false } };
    await sair();
    expect(m.pushes).toHaveLength(1);
    expect(m.whats).toHaveLength(1);
    m.rpc.brizu_pedir_saida_do_segundo_fator = { data: null };
    expect(await sair()).toMatchObject({ ok: false });
  });

  it("passada a espera, entra, avisa e não faz outro pedido", async () => {
    m.rpc.brizu_concluir_saida_do_segundo_fator = { data: true };
    expect(await sair()).toEqual({ ok: true, entrou: true });
    expect(pedidas()).toEqual(["brizu_concluir_saida_do_segundo_fator"]);
    expect(m.pushes).toEqual(["user-1"]);
    expect(m.whats[0]![2]).toContain("abriu sem o aplicativo autenticador");
  });

  it("cancelar: sem código o banco decide se falta o e-mail; com ele, diz que provou", async () => {
    m.rpc.brizu_cancelar_saida_do_segundo_fator = { data: "confirme_o_email" };
    expect(await chamar(fator.cancelarSaidaDoFator, {})).toMatchObject({
      ok: false,
      falta_codigo: true,
      mensagem: expect.stringContaining("código do e-mail da conta"),
    });
    m.rpc.brizu_cancelar_saida_do_segundo_fator = { data: "cancelada" };
    expect(await chamar(fator.cancelarSaidaDoFator, { codigo: "482913" })).toEqual({ ok: true });
    expect(m.chamadas.map(([, a]) => a._provou_email)).toEqual([false, true]);
    m.rpc.brizu_cancelar_saida_do_segundo_fator = { data: "nao_ha" };
    expect(await chamar(fator.cancelarSaidaDoFator, {})).toMatchObject({
      ok: false,
      mensagem: expect.stringContaining("já não estava aberto"),
    });
    // só o cancelamento que valeu avisa
    expect(m.whats).toHaveLength(1);
    expect(m.whats[0]![2]).toContain("Se não foi você quem cancelou");
  });

  it("o WhatsApp só sai pela instância do Brizu, a telefone confirmado, e a falha dele não derruba o passo", async () => {
    m.rpc.brizu_concluir_saida_do_segundo_fator = { data: true };
    m.instancia = undefined;
    await sair();
    m.instancia = "otp-brizu";
    m.telefone = { phone: "5511933354701", phone_confirmed_at: null };
    await sair();
    expect(m.whats).toEqual([]);
    m.telefone = { phone: "5511933354701", phone_confirmed_at: "2026-01-01" };
    m.whatsFora = true;
    expect(await sair()).toEqual({ ok: true, entrou: true });
    expect(m.pushes).toHaveLength(3);
  });
});

it("senha nova só se esta sessão recupera a conta e o fator já saiu (3577)", async () => {
  const falta = () =>
    (fator.faltaSenhaNova as unknown as (a: unknown) => unknown)({ context: ctx() });
  m.rpc.brizu_segundo_fator_da_conta = { data: "nenhum" };
  for (const [sessao, espera] of [
    ["sessao-1", true],
    ["outra", false],
    [null, false],
  ]) {
    m.rpc.brizu_sessao_em_recuperacao = { data: sessao };
    expect(await falta()).toBe(espera);
  }
  m.rpc.brizu_sessao_em_recuperacao = { data: "sessao-1" };
  m.rpc.brizu_segundo_fator_da_conta = { data: "email" };
  expect(await falta()).toBe(false);
  m.rpc.brizu_sessao_em_recuperacao = { error: { code: "57014" } };
  await expect(falta()).rejects.toThrow("Tente de novo");
  expect((fator.faltaSenhaNova as unknown as { middlewares: unknown[] }).middlewares).toEqual([
    "completa",
  ]);
});

it("a recusa do banco vira a frase da tela", async () => {
  m.rpc.brizu_segundo_fator_da_conta = { data: "nenhum" };
  m.rpc.brizu_recusa_do_segundo_fator = { data: "email_nao_confirmado" };
  expect(await chamar(fator.meuSegundoFator)).toMatchObject({
    recusa: "Para usar o segundo fator, confirme antes um e-mail.",
  });
  m.rpc.brizu_recusa_do_segundo_fator = { data: null };
  expect(await chamar(fator.meuSegundoFator)).toMatchObject({ recusa: null });
});
