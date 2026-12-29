/**
 * O código do WhatsApp com duas finalidades (migração 20261124003392), por comportamento: as funções de verdade, a de
 * entrada e a daqui, sobre a mesma tabela em memória. O código de uma finalidade não serve na outra, e a cota de uma não gasta a da outra.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown> & { id: string };
const m = vi.hoisted(() => ({
  linhas: [] as Record<string, unknown>[],
  cotas: {} as Record<string, number>,
  mensagens: [] as string[],
  acoes: [] as string[],
  humano: { ok: true } as { ok: boolean; motivo?: string },
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    validator: (v: (d: unknown) => unknown) => ({
      handler: (h: (a: { data: unknown }) => unknown) => (a: { data: unknown }) =>
        h({ data: v(a.data) }),
    }),
  }),
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/config/ambiente.server", () => ({
  ehProducao: () => false,
  lerAmbiente: (n: string) =>
    ({ OTP_HMAC_SECRET: "segredo-de-teste-com-32-caracteres", OTP_WA_INSTANCE: "plataforma" })[n],
}));
vi.mock("@/lib/conta/turnstile.server", () => ({
  verificarTurnstile: async (_t: unknown, acao: string) => {
    m.acoes.push(acao);
    return m.humano;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  sendText: async (_i: string, _f: string, texto: string) => void m.mensagens.push(texto),
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const from = () => {
    const filtros: ((l: Linha) => boolean)[] = [];
    let mudar: Record<string, unknown> | null = null;
    const achar = () => (m.linhas as Linha[]).filter((l) => filtros.every((f) => f(l)));
    const resolver = () => {
      const achadas = achar();
      if (mudar) for (const l of achadas) Object.assign(l, mudar);
      return { data: achadas, error: null, count: achadas.length };
    };
    const q = {
      select: () => q,
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), q),
      gte: (c: string, v: string) => (filtros.push((l) => String(l[c]) >= v), q),
      order: () => q,
      limit: () => q,
      update: (v: Record<string, unknown>) => ((mudar = v), q),
      insert: async (v: Record<string, unknown>) => {
        const criado = new Date(Date.now() + m.linhas.length).toISOString();
        // como no banco: sem dizer, a finalidade é login
        m.linhas.push({
          id: `c${m.linhas.length}`,
          attempts: 0,
          created_at: criado,
          finalidade: "login",
          ...v,
        });
        return { error: null };
      },
      maybeSingle: async () => ({ data: achar().at(-1) ?? null, error: null }),
      then: (ok: (r: unknown) => unknown) => Promise.resolve(resolver()).then(ok),
    };
    return q;
  };
  const rpc = async (nome: string, a: { _key: string; _limit: number }) => {
    // a cota de verdade roda por cima deste contador
    if (nome === "rate_limit_check") {
      const n = (m.cotas[a._key] = (m.cotas[a._key] ?? 0) + 1);
      return { data: [{ allowed: n <= a._limit, current_count: n, retry_after: 1 }], error: null };
    }
    // o login para aqui, depois do código certo: o resto dele tem teste próprio
    return { data: true, error: null };
  };
  return { supabaseAdmin: { from, rpc } };
});

const { conferirCodigo, enviarCodigo } = await import("@/lib/conta/codigo-de-exclusao.server");
const { sendWhatsAppOtp, verifyWhatsAppOtp } = await import("@/lib/conta/auth-otp.functions");
const FONE = "5511977770001";
const entrar = () => sendWhatsAppOtp({ data: { phone: FONE } });
/** O login aceitou o código (e parou na regra de quem administra, que só responde depois do código certo). */
const loginAceita = async (code: string) => {
  const r = await verifyWhatsAppOtp({ data: { phone: FONE, code } });
  return "code" in r && r.code === "CONTA_COM_PAPEL";
};
const ultimoCodigo = () => /\d{6}/.exec(m.mensagens.at(-1) ?? "")![0];

beforeEach(() => {
  m.linhas = [];
  m.cotas = {};
  m.mensagens = [];
  m.acoes = [];
  m.humano = { ok: true };
});

describe("código com finalidade", () => {
  it("o código daqui não serve no login, e vale uma vez só", async () => {
    await enviarCodigo(FONE, "t", "ip");
    const codigo = ultimoCodigo();
    expect(await loginAceita(codigo)).toBe(false);
    expect(await conferirCodigo(FONE, codigo, "ip")).toEqual({ ok: true });
    expect((await conferirCodigo(FONE, codigo, "ip")).ok).toBe(false);
  });

  it("o código do login não serve aqui", async () => {
    await entrar();
    const codigo = ultimoCodigo();
    expect(await conferirCodigo(FONE, codigo, "ip")).toEqual({ ok: false, motivo: "invalido" });
    expect(await loginAceita(codigo)).toBe(true);
  });

  it("o resumo também separa: trocar a finalidade da linha não faz o código servir", async () => {
    await enviarCodigo(FONE, "t", "ip");
    m.linhas[0]!.finalidade = "login";
    expect(await loginAceita(ultimoCodigo())).toBe(false);
  });

  it("pedir a exclusão não atrapalha nem gasta o login de quem está entrando", async () => {
    await entrar();
    const codigo = ultimoCodigo();
    for (let i = 0; i < 5; i++) await enviarCodigo(FONE, "t", "ip-do-robo");
    expect(m.mensagens).toHaveLength(4); // 1 de login e 3 daqui: a cota segura as outras
    expect(await loginAceita(codigo)).toBe(true);
    expect(await entrar()).toEqual({ ok: true });
  });

  it("o robô barrado não gasta a cota do telefone", async () => {
    m.humano = { ok: false, motivo: "recusado" };
    expect(await enviarCodigo(FONE, undefined, "ip")).toEqual({ ok: false, motivo: "robo" });
    expect(Object.keys(m.cotas).some((c) => c.includes("phone"))).toBe(false);
    expect(m.mensagens).toEqual([]);
  });

  it("confere a ação própria do 'não sou robô' e diz para que o código serve", async () => {
    await entrar();
    await enviarCodigo(FONE, "t", "ip");
    expect(m.acoes).toEqual(["login_whatsapp", "pedir_exclusao"]);
    expect(m.mensagens[1]).toMatch(
      /^Seu código para pedir a exclusão dos seus dados é \d{6}\. Ele vale por 5 minutos\. Se não foi você, ignore esta mensagem\.$/,
    );
  });

  it("vencido e com tentativas demais são recusados", async () => {
    await enviarCodigo(FONE, "t", "ip");
    const codigo = ultimoCodigo();
    m.linhas[0]!.attempts = 5;
    expect(await conferirCodigo(FONE, codigo, "ip")).toMatchObject({ motivo: "excedido" });
    Object.assign(m.linhas[0]!, { attempts: 0, expires_at: "2020-01-01T00:00:00Z" });
    expect(await conferirCodigo(FONE, codigo, "ip")).toMatchObject({ motivo: "vencido" });
  });
});
