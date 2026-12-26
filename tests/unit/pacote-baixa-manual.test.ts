import { beforeEach, describe, expect, it, vi } from "vitest";

// Baixa de sessão de pacote sem agendamento (Pacotes vendidos): brizu_usar_sessao_do_pacote pela
// SESSÃO do usuário (migração 20261124003183); quem decide é o banco (operadores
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
const PEDIDO = "22222222-2222-4222-8222-222222222222";
const ANA = "33333333-3333-4333-8333-333333333333";
const CORTE = "44444444-4444-4444-8444-444444444444";
const contexto = {
  userId: "u1",
  supabase: {
    rpc: async (nome: string, args: unknown) => {
      estado.rpcs.push({ nome, args });
      return { data: estado.resposta, error: estado.erro };
    },
  },
};
const baixa = (atendimento: unknown = null) =>
  (consumePackageSession as unknown as Fn)({
    data: { clientPackageId: PACOTE, pedidoId: PEDIDO, atendimento },
    context: contexto,
  });

beforeEach(() => {
  estado.rpcs = [];
  estado.resposta = null;
  estado.erro = null;
});

describe("consumePackageSession (baixa manual)", () => {
  it("chama a função do banco pela sessão e devolve as sessões restantes", async () => {
    estado.resposta = [{ ok: true, sessions_left: 3, error: null, ja_usada: false }];
    expect(await baixa({ professionalId: ANA, serviceId: CORTE })).toEqual({
      sessionsLeft: 3,
      jaUsada: false,
    });
    await baixa();
    const pedido = { _client_package_id: PACOTE, _pedido_id: PEDIDO };
    expect(estado.rpcs).toEqual([
      {
        nome: "brizu_usar_sessao_do_pacote",
        args: { ...pedido, _professional_id: ANA, _service_id: CORTE },
      },
      {
        nome: "brizu_usar_sessao_do_pacote",
        args: { ...pedido, _professional_id: undefined, _service_id: undefined },
      },
    ]);
  });

  it("profissional sem serviço nem chega ao banco", async () => {
    await expect(async () => baixa({ professionalId: ANA })).rejects.toThrow();
    expect(estado.rpcs).toEqual([]);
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
    ["profissional_invalido", /não está mais ativo/],
    ["servico_invalido", /serviço que o pacote cobre/],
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
