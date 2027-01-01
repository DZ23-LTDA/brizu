/**
 * Exclusão da própria conta (Apple 5.1.1(v), Google Play, LGPD).
 * Login recente obrigatório. Cliente sem vínculos: apagada na hora pela função
 * do banco (sessões e refresh tokens saem em cascata), com o pedido registrado
 * ANTES e fechado pela própria função. Vínculo
 * (loja, equipe, profissional, assinatura, concessão, papel que não é de
 * cliente): pedido pendente, conta segue ativa (carência), nada é apagado.
 *
 * Mock único do Supabase em modo estrito (correção 11): as tabelas de vínculo,
 * os papéis e os pedidos são tabelas de verdade, com linhas de OUTRA conta ao
 * lado (só os vínculos da própria conta contam), e a função
 * excluir_conta_de_cliente é uma RPC registrada.
 *
 * Aqui só a DELEGAÇÃO (argumentos e leitura da resposta). O efeito da função
 * do banco (apaga a conta, fecha o pedido sem dado pessoal, audita, e um
 * impedimento não muda nada) é provado executando-a em
 * tests/sql/exclusao-de-conta-comportamento.sql (npm run test:db-local).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** o que a função do banco devolve; `pedidoNaHora` = o pedido já estava gravado ao chamá-la */
  respostaRpc: "excluida" as unknown,
  pedidoNaHora: null as null | boolean,
  /** fotos de perfil: a ordem do que aconteceu (registrar, conta, limpar, cancelar) */
  passos: [] as string[],
  registrarOk: true,
  /** o que a conferência (_so_conferir) devolve */
  respostaConferencia: "livre" as unknown,
  reservaOk: true,
  contaExiste: true,
  prorrogaOk: true,
  liberadas: [] as string[],
  acessosDoSuporte: [] as Array<{ aberta: boolean; na_minha_conta: boolean }>,
  numero: { situacao: "liberado" } as { situacao: string },
  adiantados: 0,
}));
vi.mock("@/lib/conta/pedido-do-numero.server", () => ({
  liberarPeloNumero: async () => m.numero,
}));
vi.mock("@/lib/plataforma/avisos-de-exclusao.server", () => ({
  adiantarAvisosDeExclusao: async () => {
    m.adiantados++;
  },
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

// createServerFn de mentira: devolve o handler já com validação da entrada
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
        // assíncrono como a server function real: entrada inválida vira rejeição
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () =>
    new Request("https://brizu.com.br/x", { headers: { authorization: "Bearer jwt-1" } }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import {
  desistirDaExclusao,
  excluirMinhaConta,
  meuPedidoDeExclusao,
  LOGIN_RECENTE_SEGUNDOS,
  PRAZO_EXCLUSAO_DIAS,
  ultimoLogin,
  VINCULOS_QUE_ADIAM,
} from "@/lib/plataforma/exclusao-de-conta.functions";

type Chamada = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const agora = () => Math.floor(Date.now() / 1000);
const chamar = (data: unknown, loginHaSegundos = 60) =>
  (excluirMinhaConta as unknown as Chamada)({
    data,
    context: {
      userId: "user-1",
      claims: {
        email: "pessoa@exemplo.com.br",
        amr: [{ method: "password", timestamp: agora() - loginHaSegundos }],
      },
    },
  });

const PENDENTE = { resultado: "pendente", prazoDias: PRAZO_EXCLUSAO_DIAS, porque: "vinculo" };
const FALHA = { ...PENDENTE, porque: "falha" };

type Tabelas = Record<string, Record<string, unknown>[]>;
type Extra = Parameters<typeof makeSupabaseMock>[1];
/** Erro na consulta dos acessos do suporte; nenhum é o padrão. */
const banco = { erroSuporte: null as { message: string } | null };
/**
 * Toda tabela de vínculo tem uma linha de OUTRA conta (user-2); `ajuste`
 * acrescenta o que a conta user-1 tem.
 */
function montar(ajuste: (t: Tabelas) => void = () => {}, extra: Extra = {}) {
  const tabelas: Tabelas = {
    // pedido aberto de OUTRA conta, à frente: nunca pode ser reaproveitado
    account_deletion_requests: [
      { id: "pedido-de-outra", user_id: "user-2", status: "pendente", tipo: "pendente" },
    ],
    user_roles: [{ user_id: "user-2", role: "owner" }],
  };
  for (const [nome, coluna] of VINCULOS_QUE_ADIAM) tabelas[nome] = [{ [coluna]: "user-2" }];
  ajuste(tabelas);
  m.sb = makeSupabaseMock(tabelas, {
    gravar: true,
    // um pedido pendente por conta (índice único parcial no banco)
    unicas: { account_deletion_requests: ["user_id", "status"] },
    padroes: { account_deletion_requests: { id: "pedido-novo", status: "pendente" } },
    rpc: {
      brizu_suporte_da_conta: () => ({ data: m.acessosDoSuporte, error: banco.erroSuporte }),
      excluir_conta_de_cliente: (args) => {
        const a = args as { _pedido_id: string; _so_conferir?: boolean };
        // conferência (decisão C): mesmas regras, nada apagado
        if (a._so_conferir) return m.respostaConferencia;
        m.pedidoNaHora = m.sb!.tabelas.account_deletion_requests!.some(
          (p) => p.id === a._pedido_id,
        );
        m.passos.push("conta");
        return m.respostaRpc;
      },
    },
    ...extra,
  });
  // conta ainda existe? (sem reserva das fotos: troca em andamento ou conta já apagada)
  (m.sb as unknown as { auth: unknown }).auth = {
    admin: {
      getUserById: async () =>
        m.contaExiste
          ? { data: { user: { id: "user-1" } }, error: null }
          : { data: { user: null }, error: { status: 404, message: "User not found" } },
    },
  };
}
/** pedidos da PRÓPRIA conta (a tabela tem também o pedido aberto de outra) */
const pedidos = () =>
  m.sb!.tabelas.account_deletion_requests!.filter((p) => p.user_id === "user-1");
const pedidoDeOutra = () =>
  m.sb!.tabelas.account_deletion_requests!.find((p) => p.id === "pedido-de-outra");
/** chamadas que APAGAM (fora a conferência, que não apaga nada) */
const exclusoes = () =>
  m.sb!.chamadasRpc.filter(
    (c) =>
      c.nome === "excluir_conta_de_cliente" && !(c.args as { _so_conferir?: boolean })._so_conferir,
  );
const conferencias = () =>
  m.sb!.chamadasRpc.filter((c) => (c.args as { _so_conferir?: boolean })._so_conferir === true);
/** olhar se o suporte está na conta não muda nada */
const outrasRpcs = () => m.sb!.chamadasRpc.filter((c) => c.nome !== "brizu_suporte_da_conta");
const nadaFeito = () => {
  expect(m.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  expect(outrasRpcs()).toEqual([]);
};

describe("excluirMinhaConta", () => {
  beforeEach(() => {
    m.respostaRpc = "excluida";
    m.pedidoNaHora = null;
    m.passos = [];
    m.registrarOk = true;
    m.respostaConferencia = "livre";
    m.reservaOk = true;
    m.contaExiste = true;
    m.prorrogaOk = true;
    m.liberadas = [];
    m.acessosDoSuporte = [];
    m.adiantados = 0;
    banco.erroSuporte = null;
    m.numero = { situacao: "liberado" };
    montar();
  });

  it("a equipe do Brizu está na conta: avisa e não registra pedido nenhum", async () => {
    m.acessosDoSuporte = [{ aberta: true, na_minha_conta: true }];
    expect(await chamar({ confirmacao: "EXCLUIR" })).toEqual({ resultado: "suporte_aberto" });
    nadaFeito();
    // acesso já encerrado, ou aberto na conta de outra pessoa do estabelecimento, não impede
    m.acessosDoSuporte = [
      { aberta: false, na_minha_conta: true },
      { aberta: true, na_minha_conta: false },
    ];
    expect(await chamar({ confirmacao: "EXCLUIR" })).toEqual({ resultado: "excluida" });
  });

  it("não conferiu o suporte: na dúvida recusa, sem registrar pedido", async () => {
    banco.erroSuporte = { message: "fora do ar" };
    await expect(chamar({ confirmacao: "EXCLUIR" })).rejects.toThrow(/Tente de novo/);
    nadaFeito();
  });

  it.each(["a_confirmar", "aparelho_desconhecido"])(
    "número herdado em conta com vínculo (%s): nenhum pedido é aberto para a equipe",
    async (resultado) => {
      m.numero = { situacao: resultado };
      montar((t) => t.shop_members!.push({ user_id: "user-1" }));
      expect(await chamar({ confirmacao: "EXCLUIR" })).toEqual({ resultado });
      expect(pedidos()).toEqual([]);
    },
  );

  it("LGPD: confere sem apagar, registra a limpeza, apaga a conta e SÓ DEPOIS as fotos", async () => {
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual({ resultado: "excluida" });
    expect(conferencias()).toEqual([
      {
        nome: "excluir_conta_de_cliente",
        args: { _user_id: "user-1", _pedido_id: "pedido-novo", _so_conferir: true },
      },
    ]);
    expect(m.passos).toEqual(["registrar user-1", "conta", "limpar"]);
    // a reserva das fotos foi solta no fim
    expect(m.liberadas).toEqual(["reserva-1"]);
  });

  it.each([
    ["vinculo", PENDENTE],
    [{ data: null, error: { status: 500, message: "timeout" } }, FALHA],
  ])(
    "LGPD: vínculo criado no meio / falha na exclusão real (%j): conta e fotos ficam",
    async (resposta, esperado) => {
      m.respostaRpc = resposta;
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(esperado);
      // a conta não saiu: o registro é cancelado e as fotos não são tocadas
      expect(m.passos).toEqual(["registrar user-1", "conta", "cancelar user-1"]);
      expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
    },
  );

  it("reserva perdida antes de apagar a conta (outro envio entrou): nada é apagado", async () => {
    m.prorrogaOk = false;
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(FALHA);
    expect(exclusoes()).toEqual([]);
    expect(m.passos).toEqual(["registrar user-1", "cancelar user-1"]);
    expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
  });

  it("limpeza não registrada: a conta NÃO é apagada", async () => {
    m.registrarOk = false;
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(FALHA);
    expect(exclusoes()).toEqual([]);
    expect(m.passos.includes("limpar")).toBe(false);
  });

  it("nova tentativa com a conta já apagada: a função do banco só fecha o pedido", async () => {
    m.reservaOk = false;
    m.contaExiste = false;
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual({ resultado: "excluida" });
    expect(conferencias()).toEqual([]);
    expect(exclusoes()).toEqual([
      { nome: "excluir_conta_de_cliente", args: { _user_id: "user-1", _pedido_id: "pedido-novo" } },
    ]);
  });

  it("fotos em uso (outra troca em andamento): nada é conferido, apagado nem excluído", async () => {
    m.reservaOk = false;
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(FALHA);
    expect(conferencias()).toEqual([]);
    expect(exclusoes()).toEqual([]);
    expect(m.passos).toEqual([]);
    expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
  });

  it.each([
    ["vinculo", PENDENTE],
    ["cancelada", FALHA],
    [{ data: null, error: { status: 500, message: "timeout" } }, FALHA],
  ])(
    "LGPD: conferência não liberou (%j): nem foto nem conta são tocadas",
    async (resposta, esperado) => {
      m.respostaConferencia = resposta;
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(esperado);
      expect(m.passos).toEqual([]);
      expect(exclusoes()).toEqual([]);
      expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
    },
  );

  it("exige digitar EXCLUIR (nada é gravado nem apagado sem isso)", async () => {
    await expect(chamar({ confirmacao: "excluir" })).rejects.toThrow();
    await expect(chamar({})).rejects.toThrow();
    expect(m.sb!.chamadas).toEqual([]);
    expect(outrasRpcs()).toEqual([]);
  });

  it("login antigo pede para entrar de novo, sem gravar nem apagar", async () => {
    const r = await chamar({ confirmacao: "EXCLUIR" }, LOGIN_RECENTE_SEGUNDOS + 60);
    expect(r).toEqual({ resultado: "reautenticar" });
    expect(m.sb!.chamadas).toEqual([]);
    expect(outrasRpcs()).toEqual([]);
  });

  it("token sem amr também pede login de novo", () => {
    expect(ultimoLogin({})).toBeNull();
    expect(ultimoLogin({ amr: [{ timestamp: 10 }, { timestamp: 30 }] })).toBe(30);
  });

  it("cliente (vínculos só de OUTRA conta): registra o pedido ANTES e a função do banco apaga", async () => {
    const r = await chamar({ confirmacao: "EXCLUIR", motivo: "não uso mais" });
    expect(r).toEqual({ resultado: "excluida" });
    expect(pedidos()).toEqual([
      {
        id: "pedido-novo",
        status: "pendente",
        user_id: "user-1",
        email: "pessoa@exemplo.com.br",
        tipo: "imediata",
        motivo: "não uso mais",
      },
    ]);
    expect(exclusoes()).toEqual([
      { nome: "excluir_conta_de_cliente", args: { _user_id: "user-1", _pedido_id: "pedido-novo" } },
    ]);
    // o pedido já estava gravado quando a função do banco foi chamada
    expect(m.pedidoNaHora).toBe(true);
    // o fechamento do pedido é feito pela própria função do banco
    expect(m.sb!.chamadas.filter((c) => c.operacao === "update")).toEqual([]);
  });

  it("vínculo criado no meio (a função do banco responde vinculo): pedido pendente", async () => {
    m.respostaRpc = "vinculo";
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(PENDENTE);
    expect(pedidos()[0]).toMatchObject({ status: "pendente", tipo: "imediata" });
  });

  it.each(VINCULOS_QUE_ADIAM.map(([t, c]) => [t, c] as const))(
    "vínculo em %s: pedido pendente; nada apagado nem bloqueado (carência)",
    async (tabela, coluna) => {
      montar((t) => {
        t[tabela]!.push({ [coluna]: "user-1" });
      });
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(PENDENTE);
      expect(outrasRpcs()).toEqual([]);
      expect(pedidos()).toEqual([
        expect.objectContaining({
          user_id: "user-1",
          tipo: "pendente",
          email: "pessoa@exemplo.com.br",
        }),
      ]);
    },
  );

  it.each(["super_admin", "owner", "admin", "manager", "reception", "papel_novo"])(
    "papel %s (qualquer um que não seja de cliente) adia a exclusão",
    async (papel) => {
      montar((t) => {
        t.user_roles!.push({ user_id: "user-1", role: papel });
      });
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual(PENDENTE);
      expect(outrasRpcs()).toEqual([]);
    },
  );

  it.each(["customer", "user"])(
    "papel de cliente (%s) não impede a exclusão imediata",
    async (papel) => {
      montar((t) => {
        t.user_roles!.push({ user_id: "user-1", role: papel });
      });
      const r = await chamar({ confirmacao: "EXCLUIR" });
      expect(r).toEqual({ resultado: "excluida" });
    },
  );

  it("falha na função do banco: pedido segue aberto (pendente), nunca 'concluída'", async () => {
    m.respostaRpc = { data: null, error: { status: 500, message: "timeout" } };
    const r = await chamar({ confirmacao: "EXCLUIR" });
    // a tela diz que foi falha técnica (não inventa vínculo)
    expect(r).toEqual(FALHA);
    expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
    expect(m.sb!.chamadas.filter((c) => c.operacao === "update")).toEqual([]);
  });

  it("pedido repetido reaproveita o que já está aberto (sem duplicar)", async () => {
    montar((t) => {
      t.shops!.push({ owner_id: "user-1" });
      t.account_deletion_requests!.push({
        id: "pedido-aberto",
        user_id: "user-1",
        status: "pendente",
        tipo: "pendente",
      });
    });
    const r = await chamar({ confirmacao: "EXCLUIR" });
    expect(r).toEqual(PENDENTE);
    expect(pedidos()).toEqual([expect.objectContaining({ id: "pedido-aberto" })]);
  });

  it("cliente com pedido já aberto: a exclusão usa o pedido aberto", async () => {
    montar((t) => {
      t.account_deletion_requests!.push({
        id: "pedido-aberto",
        user_id: "user-1",
        status: "pendente",
        tipo: "pendente",
      });
    });
    await expect(chamar({ confirmacao: "EXCLUIR" })).resolves.toEqual({ resultado: "excluida" });
    expect(exclusoes()[0]!.args).toEqual({ _user_id: "user-1", _pedido_id: "pedido-aberto" });
    expect(pedidos()).toHaveLength(1);
    expect(pedidoDeOutra()).toEqual({
      id: "pedido-de-outra",
      user_id: "user-2",
      status: "pendente",
      tipo: "pendente",
    });
  });

  it.each([
    [{ situacao: "a_confirmar" }, { resultado: "a_confirmar" }],
    [{ situacao: "aparelho_desconhecido" }, { resultado: "aparelho_desconhecido" }],
  ])("ataque: quem herdou o número não apaga a conta na hora (%j)", async (numero, esperado) => {
    montar();
    m.numero = numero;
    await expect(chamar({ confirmacao: "EXCLUIR" })).resolves.toEqual(esperado);
    m.numero = { situacao: "falha" };
    await expect(chamar({ confirmacao: "EXCLUIR" })).rejects.toThrow(/Tente de novo/);
    m.numero = { situacao: "liberado" };
    expect(m.passos).toEqual([]);
    expect(m.sb!.tabelas.account_deletion_requests).toHaveLength(1);
  });

  it("erro ao conferir um vínculo não apaga nada e pede nova tentativa", async () => {
    montar(() => {}, { erros: { "shop_members.select": { message: "caiu" } } });
    await expect(chamar({ confirmacao: "EXCLUIR" })).rejects.toThrow(/Tente de novo/);
    nadaFeito();
  });

  it("erro ao conferir os papéis não apaga nada e pede nova tentativa", async () => {
    montar(() => {}, { erros: { "user_roles.select": { message: "caiu" } } });
    await expect(chamar({ confirmacao: "EXCLUIR" })).rejects.toThrow(/Tente de novo/);
    nadaFeito();
  });
});

describe("confirmação por e-mail e desistência", () => {
  const conta = (email: string) => ({
    data: { confirmacao: "EXCLUIR" },
    context: {
      userId: "user-1",
      claims: { email, amr: [{ method: "password", timestamp: agora() - 60 }] },
    },
  });
  const comoUser1 = (fn: unknown) =>
    (fn as Chamada)({ data: {}, context: { userId: "user-1", claims: {} } });
  const comDona = (t: Tabelas) => t.shops!.push({ owner_id: "user-1" });

  beforeEach(() => {
    m.numero = { situacao: "liberado" };
    m.respostaRpc = "excluida";
    m.respostaConferencia = "livre";
    m.reservaOk = true;
    m.prorrogaOk = true;
    m.registrarOk = true;
    m.adiantados = 0;
    montar();
  });

  it("excluir na hora e deixar pedido pendente adiantam a fila de avisos, uma vez cada", async () => {
    await (excluirMinhaConta as unknown as Chamada)(conta("pessoa@exemplo.com.br"));
    expect(m.adiantados).toBe(1);
    montar(comDona);
    await (excluirMinhaConta as unknown as Chamada)(conta("dona@exemplo.com.br"));
    expect(m.adiantados).toBe(2);
  });

  it("desistir cancela só o pedido pendente da própria conta, sem guardar o e-mail", async () => {
    montar(comDona);
    await (excluirMinhaConta as unknown as Chamada)(conta("dona@exemplo.com.br"));
    expect(await comoUser1(meuPedidoDeExclusao)).toEqual({ pendente: true });
    expect(await comoUser1(desistirDaExclusao)).toEqual({ desistiu: true });
    expect(pedidos()).toEqual([
      expect.objectContaining({ status: "cancelada", email: null, motivo: null }),
    ]);
    expect(pedidos()[0]!.desistencia).toContain("própria pessoa");
    expect(pedidoDeOutra()).toEqual(expect.objectContaining({ status: "pendente" }));
    expect(await comoUser1(meuPedidoDeExclusao)).toEqual({ pendente: false });
  });

  it("pedido já concluído da própria conta não é reescrito pela desistência", async () => {
    montar((t) =>
      t.account_deletion_requests!.push({
        id: "pedido-antigo",
        user_id: "user-1",
        status: "concluida",
        tipo: "pendente",
      }),
    );
    expect(await comoUser1(desistirDaExclusao)).toEqual({ desistiu: false });
    expect(pedidos()).toEqual([
      expect.objectContaining({ id: "pedido-antigo", status: "concluida" }),
    ]);
  });

  const comPedidoAberto = () =>
    montar((t) =>
      t.account_deletion_requests!.push({
        id: "pedido-da-dona",
        user_id: "user-1",
        status: "pendente",
        tipo: "pendente",
      }),
    );

  it.each(["a_confirmar", "aparelho_desconhecido"])(
    "quem herdou o número (%s) não vê nem cancela o pedido da dona da conta",
    async (situacao) => {
      comPedidoAberto();
      m.numero = { situacao };
      expect(await comoUser1(meuPedidoDeExclusao)).toEqual({ pendente: false, numero: situacao });
      expect(await comoUser1(desistirDaExclusao)).toEqual({ desistiu: false, numero: situacao });
      expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
    },
  );

  it("sem pedido aberto, quem herdou o número recebe a mesma resposta: nada revela se existe", async () => {
    m.numero = { situacao: "a_confirmar" };
    expect(await comoUser1(meuPedidoDeExclusao)).toEqual({
      pendente: false,
      numero: "a_confirmar",
    });
  });

  it("não conferiu o número: não mostra nem cancela", async () => {
    comPedidoAberto();
    m.numero = { situacao: "falha" };
    await expect(comoUser1(meuPedidoDeExclusao)).rejects.toThrow(/Tente de novo/);
    await expect(comoUser1(desistirDaExclusao)).rejects.toThrow(/Tente de novo/);
    expect(pedidos()).toEqual([expect.objectContaining({ status: "pendente" })]);
  });

  it("sem pedido pendente não há o que desistir, e o de outra conta fica", async () => {
    expect(await comoUser1(desistirDaExclusao)).toEqual({ desistiu: false });
    expect(pedidoDeOutra()).toEqual(expect.objectContaining({ status: "pendente" }));
  });
});
