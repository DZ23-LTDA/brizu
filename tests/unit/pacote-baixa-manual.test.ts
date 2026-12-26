import { beforeEach, describe, expect, it, vi } from "vitest";

// Baixa manual de sessão de pacote (Pacotes vendidos): consume_package_session pela
// SESSÃO do usuário (migração 20261124001970); quem decide é o banco (operadores
// da agenda, loja que pode escrever). Aqui: a chamada certa e cada recusa em texto.

const estado = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: unknown }>,
  resposta: null as unknown,
  erro: null as null | { message: string; code?: string },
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
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { consumePackageSession, mensagemDaBaixaDePacote } =
  await import("@/lib/financeiro/packages.functions");

type Fn = (a: { data: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const PACOTE = "11111111-1111-4111-8111-111111111111";
const contexto = {
  userId: "u1",
  supabase: {
    rpc: async (nome: string, args: unknown) => {
      estado.rpcs.push({ nome, args });
      return { data: estado.resposta, error: estado.erro };
    },
  },
};
const baixa = () =>
  (consumePackageSession as unknown as Fn)({
    data: { clientPackageId: PACOTE },
    context: contexto,
  });

beforeEach(() => {
  estado.rpcs = [];
  estado.resposta = null;
  estado.erro = null;
});

describe("consumePackageSession (baixa manual)", () => {
  it("chama a função do banco pela sessão e devolve as sessões restantes", async () => {
    estado.resposta = [{ ok: true, sessions_left: 3, error: null }];
    expect(await baixa()).toEqual({ ok: true, sessionsLeft: 3 });
    expect(estado.rpcs).toEqual([
      { nome: "consume_package_session", args: { _client_package_id: PACOTE } },
    ]);
  });

  it("sem permissão (42501): texto de quem pode, não 'permission denied'", async () => {
    estado.erro = { message: "forbidden", code: "42501" };
    await expect(baixa()).rejects.toThrow(/dona, a gerência ou a recepção/);
  });

  it.each([
    ["read_only", /regularizado pela dona/],
    ["depleted", /não tem mais sessões/],
    ["expired", /venceu/],
    ["not_active", /não está ativo/],
  ])("recusa %s vira texto", async (code, texto) => {
    estado.resposta = [{ ok: false, sessions_left: 0, error: code }];
    await expect(baixa()).rejects.toThrow(texto);
  });

  it("resposta vazia ou erro desconhecido não passa calado", async () => {
    await expect(baixa()).rejects.toThrow(/Não foi possível dar baixa/);
    estado.erro = { message: "rede" };
    await expect(baixa()).rejects.toThrow(/Não foi possível dar baixa/);
  });

  it("código desconhecido tem texto genérico", () => {
    expect(mensagemDaBaixaDePacote("xyz")).toMatch(/Não foi possível/);
  });
});
