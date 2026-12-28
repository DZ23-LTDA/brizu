import { beforeEach, describe, expect, it, vi } from "vitest";

/* 1.206: o envio passa por limite, captcha e consentimento antes de chegar ao banco. */
const estado = vi.hoisted(() => ({
  permitido: true,
  contados: 0,
  captcha: { ok: true } as { ok: true } | { ok: false; motivo: "recusado" | "indisponivel" },
  chamadas: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  erro: null as null | { code: string; message: string },
  resposta: { ok: true } as Record<string, unknown>,
  log: [] as unknown[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown }) => unknown) =>
        async (a: { data?: unknown } = {}) =>
          h({ data: validar(a.data) }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/lib/config/ambiente.server", () => ({ lerAmbiente: () => "segredo-de-teste" }));
vi.mock("@/lib/seguranca/assinatura.server", () => ({ pseudonimoDoIpPorDia: () => "pseudo" }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => {
    estado.contados += 1;
    return { allowed: estado.permitido };
  },
  getClientIp: () => "1.2.3.4",
}));
vi.mock("@/lib/conta/turnstile.server", () => ({
  verificarTurnstile: async (_t: unknown, acao: string) => {
    expect(acao).toBe("denunciar");
    return estado.captcha;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: (...a: unknown[]) => estado.log.push(a) },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.chamadas.push({ nome, args });
      return { data: estado.erro ? null : estado.resposta, error: estado.erro };
    },
  },
}));

const { denunciarPerfil } = await import("@/lib/marketplace/denuncia.functions");

const base = {
  slug: "barbearia-do-ze",
  motivo: "golpe" as const,
  texto: null,
  contato: null,
  consentimento: false,
  captcha: "token",
};

beforeEach(() => {
  estado.permitido = true;
  estado.contados = 0;
  estado.captcha = { ok: true };
  estado.chamadas = [];
  estado.erro = null;
  estado.resposta = { ok: true };
  estado.log = [];
});

describe("denunciar perfil no servidor", () => {
  it("grava com a chave pseudonimizada, sem o IP", async () => {
    expect(await denunciarPerfil({ data: base })).toEqual({ ok: true, emAnalise: false });
    expect(estado.chamadas).toEqual([
      {
        nome: "brizu_denunciar_perfil",
        args: {
          _slug: "barbearia-do-ze",
          _motivo: "golpe",
          _texto: null,
          _contato: null,
          _chave: "denuncia:pseudo",
        },
      },
    ]);
  });

  it("acima do limite, sem captcha válido ou sem consentimento não chega ao banco", async () => {
    estado.permitido = false;
    expect(await denunciarPerfil({ data: base })).toEqual({ ok: false, motivo: "limite" });
    estado.permitido = true;
    estado.captcha = { ok: false, motivo: "recusado" };
    expect(await denunciarPerfil({ data: base })).toEqual({ ok: false, motivo: "captcha" });
    estado.captcha = { ok: false, motivo: "indisponivel" };
    expect(await denunciarPerfil({ data: base })).toEqual({
      ok: false,
      motivo: "captcha_indisponivel",
    });
    expect(await denunciarPerfil({ data: { ...base, contato: "eu@exemplo.com" } })).toEqual({
      ok: false,
      motivo: "sem_consentimento",
    });
    expect(estado.chamadas).toEqual([]);
    // só o primeiro caso (captcha aprovado) contou na cota
    expect(estado.contados).toBe(1);
  });

  it("repassa o 'em análise' e não leva a mensagem do banco para o log", async () => {
    estado.resposta = { ok: true, em_analise: true };
    expect(await denunciarPerfil({ data: base })).toEqual({ ok: true, emAnalise: true });
    estado.erro = { code: "XX000", message: "texto que a pessoa escreveu" };
    expect(await denunciarPerfil({ data: base })).toEqual({ ok: false, motivo: "falha" });
    expect(JSON.stringify(estado.log)).not.toContain("a pessoa escreveu");
  });
});
