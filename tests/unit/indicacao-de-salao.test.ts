import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * G4 parte 2: indicação de salão. Mínimo necessário, contato só com
 * consentimento, limite por IP e a mesma retenção na tela e no banco.
 */
const estado = vi.hoisted(() => ({
  permitido: true,
  chamadas: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  erro: null as null | { code: string; message: string },
  chaves: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown }) => unknown) => async (a: { data: unknown }) =>
        h({ data: validar(a.data) }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string) => {
    estado.chaves.push(chave);
    return { allowed: estado.permitido };
  },
  getClientIp: () => "1.2.3.4",
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.chamadas.push({ nome, args });
      return { data: estado.erro ? null : "id", error: estado.erro };
    },
  },
}));

const { normalizarContato, esquemaDaIndicacao, RETENCAO_CONTATO_MESES, RETENCAO_INDICACAO_MESES } =
  await import("@/lib/marketplace/indicacao");
const { indicarSalao, chaveDoLimite } = await import("@/lib/marketplace/indicacao.functions");
process.env.OTP_HMAC_SECRET ??= "segredo-de-teste";
const indicar = indicarSalao as unknown as (a: {
  data: unknown;
}) => Promise<Record<string, unknown>>;

const base = {
  nomeDoSalao: "Salão da Rosa",
  cidadeSlug: "registro",
  cidadeNome: "Registro",
  uf: "sp",
  contato: null as string | null,
  consentimento: false,
};

beforeEach(() => {
  estado.permitido = true;
  estado.chamadas = [];
  estado.erro = null;
  estado.chaves = [];
});

describe("contato de quem indica", () => {
  it("e-mail em minúsculas, WhatsApp com 55, vazio vira nulo", () => {
    expect(normalizarContato(" Ana@Exemplo.com ")).toEqual({
      ok: true,
      contato: "ana@exemplo.com",
    });
    expect(normalizarContato("(11) 98765-4321")).toEqual({ ok: true, contato: "+5511987654321" });
    expect(normalizarContato("   ")).toEqual({ ok: true, contato: null });
    expect(normalizarContato(null)).toEqual({ ok: true, contato: null });
  });

  it("recusa o que não é e-mail nem telefone brasileiro", () => {
    expect(normalizarContato("me chama no insta")).toEqual({ ok: false });
    expect(normalizarContato("0800 123 4567")).toEqual({ ok: false });
  });
});

describe("entrada do formulário", () => {
  it("recusa slug fora do formato, UF que não é duas letras e campos a mais", () => {
    expect(() => esquemaDaIndicacao.parse({ ...base, cidadeSlug: "Registro SP" })).toThrow();
    expect(() => esquemaDaIndicacao.parse({ ...base, uf: "SPX" })).toThrow();
    expect(() => esquemaDaIndicacao.parse({ ...base, ip: "1.2.3.4" })).toThrow();
    expect(() => esquemaDaIndicacao.parse({ ...base, nomeDoSalao: " a " })).toThrow();
  });
});

describe("indicarSalao (servidor)", () => {
  it("indicação anônima: grava pela função do banco, UF em maiúsculas, sem contato", async () => {
    expect(await indicar({ data: base })).toEqual({ ok: true });
    expect(estado.chamadas).toEqual([
      {
        nome: "brizu_indicar_salao",
        args: {
          _nome_do_salao: "Salão da Rosa",
          _cidade_slug: "registro",
          _cidade_nome: "Registro",
          _uf: "SP",
          _contato: null,
          _consentimento: false,
        },
      },
    ]);
    // o limite conta por uma chave cifrada: o IP não vai a lugar nenhum
    expect(estado.chaves).toHaveLength(1);
    expect(estado.chaves[0]).toMatch(/^indicacao-salao:[0-9a-f]{32}$/);
    expect(estado.chaves[0]).not.toContain("1.2.3.4");
    expect(JSON.stringify(estado.chamadas)).not.toContain("1.2.3.4");
  });

  it("chave do limite: cifrada com o segredo, muda com o dia e com o segredo", async () => {
    const dia1 = new Date("2026-12-09T10:00:00Z");
    const dia2 = new Date("2026-12-10T10:00:00Z");
    const a = await chaveDoLimite("1.2.3.4", dia1, "segredo-a");
    expect(a).toBe(await chaveDoLimite("1.2.3.4", new Date("2026-12-09T23:59:00Z"), "segredo-a"));
    expect(a).not.toBe(await chaveDoLimite("1.2.3.4", dia2, "segredo-a"));
    expect(a).not.toBe(await chaveDoLimite("1.2.3.4", dia1, "segredo-b"));
    expect(a).not.toBe(await chaveDoLimite("1.2.3.5", dia1, "segredo-a"));
    expect(a).not.toContain("1.2.3.4");
  });

  it("sem segredo no servidor: não grava a chave nem a indicação", async () => {
    const antes = { otp: process.env.OTP_HMAC_SECRET, cron: process.env.CRON_SECRET };
    delete process.env.OTP_HMAC_SECRET;
    delete process.env.CRON_SECRET;
    try {
      expect(await indicar({ data: base })).toEqual({ ok: false, motivo: "falha" });
      expect(estado.chaves).toEqual([]);
      expect(estado.chamadas).toEqual([]);
    } finally {
      if (antes.otp !== undefined) process.env.OTP_HMAC_SECRET = antes.otp;
      if (antes.cron !== undefined) process.env.CRON_SECRET = antes.cron;
    }
  });

  it("o mínimo de lojas da recusa no banco é o mesmo do convite e do noindex", async () => {
    const { LOJAS_MINIMAS_PARA_INDICE } = await import("@/lib/marketplace/indice-de-cidades");
    const migracao = readFileSync(
      resolve(
        __dirname,
        "../..",
        "supabase/migrations/20261124002190_brizu_indicacao_de_salao.sql",
      ),
      "utf8",
    );
    expect(migracao).toContain(`IF _lojas >= ${LOJAS_MINIMAS_PARA_INDICE} THEN`);
  });

  it("contato sem consentimento: recusa sem gravar nada", async () => {
    expect(await indicar({ data: { ...base, contato: "ana@exemplo.com" } })).toEqual({
      ok: false,
      motivo: "sem_consentimento",
    });
    expect(estado.chamadas).toEqual([]);
  });

  it("contato com consentimento: grava o contato normalizado", async () => {
    expect(
      await indicar({ data: { ...base, contato: "(11) 98765-4321", consentimento: true } }),
    ).toEqual({ ok: true });
    expect(estado.chamadas[0]?.args).toMatchObject({
      _contato: "+5511987654321",
      _consentimento: true,
    });
  });

  it("contato inválido, limite por IP e falha do banco", async () => {
    expect(await indicar({ data: { ...base, contato: "xx", consentimento: true } })).toEqual({
      ok: false,
      motivo: "contato_invalido",
    });
    estado.permitido = false;
    expect(await indicar({ data: base })).toEqual({ ok: false, motivo: "limite" });
    estado.permitido = true;
    estado.erro = { code: "XX000", message: "qualquer" };
    expect(await indicar({ data: base })).toEqual({ ok: false, motivo: "falha" });
  });

  it("o limite por IP vem antes de tudo, inclusive da validação do contato", async () => {
    estado.permitido = false;
    expect(await indicar({ data: { ...base, contato: "xx", consentimento: true } })).toEqual({
      ok: false,
      motivo: "limite",
    });
    expect(estado.chamadas).toEqual([]);
  });

  it("recusas do banco: cidade já atendida, teto global e UF inválida", async () => {
    estado.erro = { code: "P0001", message: "cidade_atendida" };
    expect(await indicar({ data: base })).toEqual({ ok: false, motivo: "cidade_atendida" });
    estado.erro = { code: "P0001", message: "limite_global" };
    expect(await indicar({ data: base })).toEqual({ ok: false, motivo: "limite" });
    estado.erro = { code: "P0001", message: "uf_invalida" };
    expect(await indicar({ data: base })).toEqual({ ok: false, motivo: "falha" });
  });

  it("o nome da cidade gravado sai do slug, não do que o navegador manda", async () => {
    await indicar({
      data: { ...base, cidadeSlug: "santa-barbara-d-oeste", cidadeNome: "<b>X</b>" },
    });
    expect(estado.chamadas[0]?.args._cidade_nome).not.toContain("<b>");
    expect(estado.chamadas[0]?.args._cidade_slug).toBe("santa-barbara-d-oeste");
  });
});

describe("retenção: a tela promete o que o banco faz", () => {
  it("6 meses para o contato e 12 para a indicação, na migração e na tela", () => {
    const migracao = readFileSync(
      resolve(
        __dirname,
        "../..",
        "supabase/migrations/20261124002190_brizu_indicacao_de_salao.sql",
      ),
      "utf8",
    );
    expect(RETENCAO_CONTATO_MESES).toBe(6);
    expect(RETENCAO_INDICACAO_MESES).toBe(12);
    expect(migracao).toContain(
      `contato_consentido_em < now() - interval '${RETENCAO_CONTATO_MESES} months'`,
    );
    expect(migracao).toContain(
      `created_at < now() - interval '${RETENCAO_INDICACAO_MESES} months'`,
    );
    // contato só com consentimento também na tabela
    expect(migracao).toContain("CHECK ((contato IS NULL) = (contato_consentido_em IS NULL))");
  });
});
