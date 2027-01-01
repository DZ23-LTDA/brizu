/**
 * Plataforma (super_admin): concluir e cancelar pedidos de exclusão. Cada ação
 * é uma escrita condicional; sem transição, não há auditoria. O pedido não
 * bloqueia a conta, então nenhuma ação mexe em ban.
 *
 * Mock único do Supabase em modo estrito (correção 11): account_deletion_requests
 * é uma tabela de verdade (com um pedido de outra pessoa ao lado) e a função
 * concluir_pedido_de_exclusao é uma RPC registrada; o teste confere o que ficou
 * gravado em cada pedido.
 *
 * Aqui só a DELEGAÇÃO (argumentos e leitura da resposta). O efeito da função
 * do banco (apaga a conta, fecha o pedido sem dado pessoal, audita, e um
 * impedimento não muda nada) é provado executando-a em
 * tests/sql/exclusao-de-conta-comportamento.sql (npm run test:db-local).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const ID = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const OUTRO = "7a2d3b4c-5e6f-4a70-9b8c-0d1e2f3a4b5c";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  superAdmin: true,
  auditorias: [] as Array<Record<string, unknown>>,
  respostaRpc: "concluida" as unknown,
  /** fotos de perfil: a ordem do que aconteceu (registrar, conta, limpar, cancelar) */
  passos: [] as string[],
  registrarOk: true,
  respostaConferencia: undefined as unknown,
  reservaOk: true,
  prorrogaOk: true,
  liberadas: [] as string[],
  adiantados: 0,
}));
vi.mock("@/lib/conta/foto-de-perfil.server", () => ({
  registrarLimpezaDeFotos: async (id: string) => {
    m.passos.push(`registrar ${id}`);
    return m.registrarOk;
  },
  cancelarLimpezaDeFotos: async (id: string) => {
    m.passos.push(`cancelar ${id}`);
  },
  limparFotosPendentes: async () => {
    m.passos.push("limpar");
    return 0;
  },
  // reserva das fotos (uma troca de cada vez): ocupada devolve null
  reservarFotos: async () => (m.reservaOk ? "reserva-1" : null),
  liberarFotos: async (_id: string, reserva: string) => {
    m.liberadas.push(reserva);
  },
  // a reserva ainda é desta operação na hora de apagar a conta?
  prorrogarFotos: async () => m.prorrogaOk,
}));

vi.mock("@/lib/plataforma/avisos-de-exclusao.server", () => ({
  adiantarAvisosDeExclusao: async () => {
    m.adiantados++;
  },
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
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!m.superAdmin) throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/lib/plataforma/platform-audit.server", () => ({
  logPlatformAudit: async (ev: Record<string, unknown>) => {
    m.auditorias.push(ev);
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import {
  platformAvisosNaoEntregues,
  platformCancelarPedidoDeExclusao,
  platformConcluirPedidoDeExclusao,
} from "@/lib/plataforma/platform-exclusoes.functions";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const ctx = { supabase: {}, userId: "admin-1", claims: { email: "admin@brizu.com.br" } };
const chamar = (fn: unknown, extra: Record<string, unknown> = {}) =>
  (fn as Chamada)({ data: { id: ID, ...extra }, context: ctx });
const concluir = (confirmacao = "pessoa@exemplo.com.br") =>
  chamar(platformConcluirPedidoDeExclusao, { confirmacao });
const cancelar = () => chamar(platformCancelarPedidoDeExclusao, { referencia: "e-mail de 26/11" });

const pedido = (extra: Record<string, unknown> = {}) => ({
  id: ID,
  user_id: "user-1",
  status: "pendente",
  email: "pessoa@exemplo.com.br",
  motivo: "não uso mais",
  desistencia: null,
  ...extra,
});
const outroPedido = () => ({
  id: OUTRO,
  user_id: "user-2",
  status: "pendente",
  email: "outra@exemplo.com.br",
  motivo: "x",
  desistencia: null,
});
function montar(meu: Record<string, unknown> = {}) {
  m.sb = makeSupabaseMock(
    { account_deletion_requests: [pedido(meu), outroPedido()] },
    {
      gravar: true,
      rpc: {
        // conferência (decisão C): mesmas regras, nada apagado; por padrão
        // espelha o resultado real ("livre" quando a conclusão passaria)
        concluir_pedido_de_exclusao: (args) => {
          if ((args as { _so_conferir?: boolean })._so_conferir)
            return (
              m.respostaConferencia ?? (m.respostaRpc === "concluida" ? "livre" : m.respostaRpc)
            );
          m.passos.push("conta");
          return m.respostaRpc;
        },
      },
    },
  );
}
const tabela = () => m.sb!.tabelas.account_deletion_requests!;
const escritas = () => m.sb!.chamadas.filter((c) => c.operacao !== "select");

describe("platform: pedidos de exclusão", () => {
  beforeEach(() => {
    m.superAdmin = true;
    m.respostaRpc = "concluida";
    m.auditorias.length = 0;
    m.passos = [];
    m.registrarOk = true;
    m.respostaConferencia = undefined;
    m.reservaOk = true;
    m.prorrogaOk = true;
    m.liberadas = [];
    montar();
  });

  it("LGPD: concluir registra a limpeza, apaga a conta e SÓ DEPOIS as fotos", async () => {
    await expect(concluir()).resolves.toEqual({ ok: true, mudou: true, status: "concluida" });
    expect(m.passos).toEqual([`registrar ${pedido().user_id}`, "conta", "limpar"]);
    expect(m.liberadas).toEqual(["reserva-1"]);
  });

  it("LGPD: impedimento criado no meio (conferência livre, conclusão recusa): conta e fotos ficam", async () => {
    m.respostaConferencia = "livre";
    m.respostaRpc = "loja";
    await expect(concluir()).rejects.toThrow(/dona de um estabelecimento/);
    expect(m.passos).toEqual([
      `registrar ${pedido().user_id}`,
      "conta",
      `cancelar ${pedido().user_id}`,
    ]);
    expect(tabela()[0]).toEqual(pedido());
  });

  it("limpeza não registrada: nada é concluído (a conclusão real nem é chamada)", async () => {
    m.registrarOk = false;
    await expect(concluir()).rejects.toThrow(/fotos de perfil/);
    expect(
      m.sb!.chamadasRpc.map((c) => (c.args as { _so_conferir?: boolean })._so_conferir),
    ).toEqual([true]);
    expect(tabela()[0]).toEqual(pedido());
  });

  it("reserva perdida antes de apagar a conta: nada é concluído (só a conferência rodou)", async () => {
    m.prorrogaOk = false;
    await expect(concluir()).rejects.toThrow(/fotos de perfil/);
    expect(m.sb!.chamadasRpc).toHaveLength(1);
    expect(m.passos).toEqual([`registrar ${pedido().user_id}`, `cancelar ${pedido().user_id}`]);
    expect(tabela()[0]).toEqual(pedido());
  });

  it("reserva ocupada e conta sem resposta clara (sem usuário, sem erro): nada é concluído", async () => {
    m.reservaOk = false;
    Object.assign(m.sb!, {
      auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } },
    });
    await expect(concluir()).rejects.toThrow(/trocando a foto/);
    expect(m.sb!.chamadasRpc).toEqual([]);
    expect(tabela()[0]).toEqual(pedido());
  });

  it("reserva ocupada porque a conta já não existe (404): conclui sem reserva", async () => {
    m.reservaOk = false;
    Object.assign(m.sb!, {
      auth: {
        admin: {
          getUserById: async () => ({
            data: { user: null },
            error: { status: 404, message: "User not found" },
          }),
        },
      },
    });
    await expect(concluir()).resolves.toMatchObject({ ok: true, status: "concluida" });
    expect(m.liberadas).toEqual([]);
  });

  it("só super_admin age", async () => {
    m.superAdmin = false;
    await expect(concluir()).rejects.toThrow(/super_admin/);
    await expect(cancelar()).rejects.toThrow(/super_admin/);
    expect(m.sb!.chamadas).toEqual([]);
    expect(m.sb!.chamadasRpc).toEqual([]);
  });

  it.each([
    ["loja", /dona de um estabelecimento/],
    ["assinatura", /assinatura Stripe/],
    ["concessao", /concedeu assinaturas/],
  ])(
    "concluir recusado pela função do banco (%s): mensagem clara, sem auditoria",
    async (r, msg) => {
      m.respostaRpc = r;
      await expect(concluir()).rejects.toThrow(msg as RegExp);
      // com impedimento já na conferência, nada é tocado e só ela roda
      expect(m.passos).toEqual([]);
      expect(m.sb!.chamadasRpc).toHaveLength(1);
      expect(m.auditorias).toHaveLength(0);
      expect(tabela()[0]).toEqual(pedido());
    },
  );

  it("concluir: a função do banco apaga, fecha e audita (com quem executou)", async () => {
    await expect(concluir()).resolves.toEqual({ ok: true, mudou: true, status: "concluida" });
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "concluir_pedido_de_exclusao",
        args: {
          _pedido_id: ID,
          _ator: "admin-1",
          _ator_email: "admin@brizu.com.br",
          _cancelar_horarios: false,
          _so_conferir: true,
        },
      },
      {
        nome: "concluir_pedido_de_exclusao",
        args: {
          _pedido_id: ID,
          _ator: "admin-1",
          _ator_email: "admin@brizu.com.br",
          _cancelar_horarios: false,
        },
      },
    ]);
    // o servidor não grava nada por fora: a função do banco faz tudo na mesma transação
    expect(escritas()).toEqual([]);
    expect(m.auditorias).toHaveLength(0);
  });

  it("concluir em corrida (a função diz que já fechou): nada muda e NÃO audita", async () => {
    m.respostaRpc = "cancelada";
    await expect(concluir()).resolves.toMatchObject({
      ok: true,
      mudou: false,
      status: "cancelada",
    });
    expect(m.auditorias).toHaveLength(0);
  });

  it("pedido já fechado: idempotente, nada muda e a função do banco nem é chamada", async () => {
    montar({ status: "concluida" });
    await expect(concluir()).resolves.toEqual({ ok: true, mudou: false, status: "concluida" });
    expect(escritas()).toEqual([]);
    expect(m.sb!.chamadasRpc).toEqual([]);
  });

  it("cancelar: grava a desistência na mesma escrita, audita e só no pedido certo", async () => {
    await expect(cancelar()).resolves.toMatchObject({ mudou: true, status: "cancelada" });
    expect(tabela()).toEqual([
      {
        ...pedido(),
        status: "cancelada",
        desistencia: "e-mail de 26/11",
        email: null,
        motivo: null,
      },
      outroPedido(),
    ]);
    // a transição é condicional: só um pedido AINDA pendente muda
    expect(escritas()).toHaveLength(1);
    expect(escritas()[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "id", ID],
        ["eq", "status", "pendente"],
      ]),
    );
    expect(m.auditorias).toEqual([
      expect.objectContaining({
        action: "account_deletion.canceled",
        reason: "desistência: e-mail de 26/11",
      }),
    ]);
  });

  it("cancelar sem a referência da desistência é recusado", async () => {
    await expect(chamar(platformCancelarPedidoDeExclusao)).rejects.toThrow();
    expect(m.sb!.chamadas).toEqual([]);
  });

  it("cancelar pedido que já saiu de pendente (fechado por outro admin): nada muda e NÃO audita", async () => {
    montar({ status: "concluida" });
    await expect(cancelar()).resolves.toEqual({ ok: true, mudou: false, status: "concluida" });
    expect(tabela()[0]).toEqual(pedido({ status: "concluida" }));
    expect(m.auditorias).toHaveLength(0);
  });

  it("concluir com resposta inesperada (não texto) é erro, não 'nada mudou'", async () => {
    m.respostaRpc = null;
    await expect(concluir()).rejects.toThrow(/inesperada/);
  });

  it("concluir com confirmação errada: recusa no SERVIDOR, sem chamar a função do banco", async () => {
    await expect(concluir("outra@pessoa.com")).rejects.toThrow(/não confere/);
    expect(m.sb!.chamadasRpc).toEqual([]);
  });

  it("a confirmação ignora maiúsculas e espaços", async () => {
    await expect(concluir("  PESSOA@exemplo.com.br ")).resolves.toMatchObject({ mudou: true });
  });
});

describe("avisos por e-mail que não chegaram", () => {
  beforeEach(() => {
    m.superAdmin = true;
    m.adiantados = 0;
    m.passos = [];
    m.respostaRpc = "concluida";
    m.respostaConferencia = undefined;
    m.reservaOk = true;
    m.registrarOk = true;
    m.prorrogaOk = true;
    montar();
  });

  const falhas = () =>
    (platformAvisosNaoEntregues as unknown as Chamada)({ data: undefined, context: ctx });
  const comFalhas = (data: unknown, erro: string | null = null) => {
    m.sb = makeSupabaseMock(
      {},
      {
        rpc: {
          brizu_avisos_de_exclusao_falhos: () => {
            if (erro) throw new Error(erro);
            return data;
          },
        },
      },
    );
  };

  it("separa os pedidos pendentes sem aviso das exclusões já concluídas", async () => {
    comFalhas([
      { pedido_id: ID, tipo: "recebido" },
      { pedido_id: OUTRO, tipo: "concluida" },
    ]);
    expect(await falhas()).toEqual({ pedidos: [ID], concluidas: 1 });
  });

  it("sem o papel a fila nem é lida", async () => {
    m.superAdmin = false;
    comFalhas([], "não era para ler");
    await expect(falhas()).rejects.toThrow(/super_admin/);
  });

  it("concluir adianta a fila; o que não mudou não adianta", async () => {
    await concluir();
    expect(m.adiantados).toBe(1);
    montar({ status: "cancelada" });
    await concluir();
    expect(m.adiantados).toBe(1);
  });
});
