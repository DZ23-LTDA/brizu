/**
 * Resgate de conta no servidor (20261124003445): quem recebe cada link, o que as telas públicas revelam e a rotina de um minuto.
 * Quem pode aprovar, a espera e as travas são do banco: tests/sql/resgate-de-conta.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rpc: {} as Record<string, { data?: unknown; error?: { code: string } | null }>,
  chamadas: [] as Array<[string, Record<string, unknown> | undefined]>,
  emails: [] as Array<{ to: string; subject: string; text: string }>,
  emailOk: true,
  limite: true as boolean | "falha",
  chaves: [] as string[],
  usos: new Map<string, number>(),
  robo: { ok: true } as { ok: true } | { ok: false; motivo: string },
  conferidos: [] as unknown[][],
  auth: vi.fn(),
  vazada: vi.fn(),
  whatsapp: vi.fn(),
  push: vi.fn(),
  instancia: "plataforma-otp" as string | undefined,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      validator: (v: (d: unknown) => unknown) => ((validar = v), b),
      handler: (h: (a: { data: unknown }) => unknown) => async (a: { data: unknown }) =>
        h({ data: validar(a.data) }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args?: Record<string, unknown>) => {
      if (nome === "brizu_devolver_tentativa") {
        for (const c of args!._chaves as string[]) m.usos.set(c, (m.usos.get(c) ?? 1) - 1);
        return { data: null, error: null };
      }
      m.chamadas.push([nome, args]);
      return { data: null, error: null, ...m.rpc[nome] };
    },
    auth: { admin: { updateUserById: m.auth } },
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  getClientIp: () => "10.0.0.1",
  checkRateLimit: async (chave: string, limite: number) => {
    m.chaves.push(chave);
    const n = (m.usos.get(chave) ?? 0) + 1;
    m.usos.set(chave, n);
    if (m.limite === "falha") throw new Error("banco fora");
    return { allowed: m.limite && n <= limite };
  },
}));
vi.mock("@/lib/conta/turnstile.server", () => ({
  verificarTurnstile: async (...a: unknown[]) => {
    m.conferidos.push(a);
    return m.robo;
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (n: string) =>
    n === "OTP_HMAC_SECRET"
      ? "segredo-de-teste-0123456789"
      : n === "OTP_WA_INSTANCE"
        ? m.instancia
        : undefined,
  ehProducao: () => false,
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (e: { to: string; subject: string; text: string }) => {
    m.emails.push(e);
    return m.emailOk ? { ok: true } : { ok: false, status: 500 };
  },
}));
vi.mock("@/lib/conta/senha-vazada", () => ({
  senhaVazada: m.vazada,
  MENSAGEM_SENHA_VAZADA: "Senha vazada.",
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendText: m.whatsapp }));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToUser: m.push }));

import * as tela from "@/lib/conta/resgate.functions";
import {
  cuidarDosResgates,
  lerTokenDeCancelar,
  linkDeCancelar,
  montarAvisoDeResgate,
  resumoDoLink,
} from "@/lib/conta/resgate.server";

const R = "11111111-1111-4111-8111-111111111111";
const DONA = "22222222-2222-4222-8222-222222222222";
const OUTRA = "33333333-3333-4333-8333-333333333333";
const chamar = (fn: unknown, data: unknown) =>
  (fn as (a: unknown) => Promise<Record<string, unknown>>)({ data });
const pedidas = () => m.chamadas.map(([nome]) => nome);
const args = (nome: string) => m.chamadas.find(([n]) => n === nome)?.[1];

beforeEach(() => {
  m.rpc = {};
  m.chamadas = [];
  m.emails = [];
  m.emailOk = true;
  m.limite = true;
  m.chaves = [];
  m.usos.clear();
  m.robo = { ok: true };
  m.conferidos = [];
  m.instancia = "plataforma-otp";
  m.auth.mockReset().mockResolvedValue({ error: null });
  m.vazada.mockReset().mockResolvedValue(false);
  m.whatsapp.mockReset().mockResolvedValue({});
  m.push.mockReset().mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
});

const PEDIDO = {
  informado: "(11) 98765-4321",
  estabelecimento: "Studio",
  contato: "11 98765-4321",
  turnstileToken: "tok",
  caixa: { emailNovo: " Nova@Exemplo.com " },
};
/** o link do último e-mail que saiu */
const linkRecebido = () => /\/auth\/recuperar-conta#(\S+)/.exec(m.emails.at(-1)!.text)![1]!;

describe("o pedido público", () => {
  it("manda o código ao e-mail novo e guarda só o resumo; não consulta conta nenhuma", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    const r = await chamar(tela.pedirResgate, PEDIDO);
    expect(r.ok).toBe(true);
    expect(pedidas()).toEqual(["brizu_abrir_pedido_de_resgate"]);
    const a = args("brizu_abrir_pedido_de_resgate")!;
    expect(a).toMatchObject({ _id: r.id, _email_novo: "nova@exemplo.com" });
    expect(String(a._informado)).toMatch(/^\d+$/);
    const codigo = /: (\d{6})/.exec(m.emails[0]!.text)![1]!;
    expect(m.emails[0]!.to).toBe("nova@exemplo.com");
    expect(m.emails[0]!.subject).not.toContain(codigo);
    expect(JSON.stringify(a)).not.toContain(codigo);
  });

  it("e-mail com números continua e-mail", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    await chamar(tela.pedirResgate, { ...PEDIDO, informado: "ana11987654321@exemplo.com" });
    expect(args("brizu_abrir_pedido_de_resgate")!._informado).toBe("ana11987654321@exemplo.com");
  });

  it("limite por endereço; contador fora do ar também barra; caixa cheia no banco não manda e-mail e diz a saída", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: false };
    const cheia = await chamar(tela.pedirResgate, PEDIDO);
    expect(cheia.ok).toBe(false);
    expect(cheia.mensagem).toContain("Continuar por aqui");
    expect(m.chaves).toEqual(["resgate:robo:ip:10.0.0.1", "resgate:pedir:ip:10.0.0.1"]);
    m.chamadas = [];
    for (const limite of [false, "falha"] as const) {
      m.limite = limite;
      expect((await chamar(tela.pedirResgate, PEDIDO)).ok).toBe(false);
    }
    expect(m.chamadas).toEqual([]);
    expect(m.emails).toEqual([]);
  });

  it.each([
    ["recusado", "não é um robô"],
    ["sem_token", "não é um robô"],
    ["indisponivel", "página de contato"],
  ])("não sou robô %s: não abre pedido, não manda e-mail e diz a saída", async (motivo, frase) => {
    m.robo = { ok: false, motivo };
    const r = await chamar(tela.pedirResgate, PEDIDO);
    expect(r).toMatchObject({ ok: false, robo: true });
    expect(r.mensagem).toContain(frase);
    expect(m.conferidos).toEqual([["tok", "resgate", "10.0.0.1"]]);
    expect(m.chaves).toEqual(["resgate:robo:ip:10.0.0.1"]);
    expect(m.chamadas).toEqual([]);
    expect(m.emails).toEqual([]);
  });

  it("ataque: um estranho pede para a caixa da vítima. Ela abre o link, e só o pedido dela anda", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    const doInvasor = await chamar(tela.pedirResgate, { ...PEDIDO, informado: "invasor@x.com" });
    expect(doInvasor.confirmado).toBe(false);
    m.chamadas = [];
    const daVitima = await chamar(tela.pedirResgate, {
      ...PEDIDO,
      informado: "vitima@x.com",
      caixa: { link: linkRecebido() },
    });
    expect(daVitima).toMatchObject({ ok: true, confirmado: true });
    expect(daVitima.id).not.toBe(doInvasor.id);
    expect(pedidas()).toEqual(["brizu_abrir_pedido_de_resgate"]);
    expect(args("brizu_abrir_pedido_de_resgate")).toMatchObject({
      _id: daVitima.id,
      _informado: "vitima@x.com",
      _email_novo: "nova@exemplo.com",
      _caixa_provada: true,
    });
    // com a caixa provada, nenhuma mensagem a mais
    expect(m.emails).toHaveLength(1);
  });

  it("link usado de novo ou adulterado: não abre pedido", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    await chamar(tela.pedirResgate, PEDIDO);
    const link = linkRecebido();
    await chamar(tela.pedirResgate, { ...PEDIDO, caixa: { link } });
    m.chamadas = [];
    for (const ruim of [link, `${link}0`, "x"]) {
      expect((await chamar(tela.pedirResgate, { ...PEDIDO, caixa: { link: ruim } })).ok).toBe(
        false,
      );
    }
    expect(m.chamadas).toEqual([]);
  });

  it("o banco falhou: o mesmo link serve de novo", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    await chamar(tela.pedirResgate, PEDIDO);
    const pelo = () => chamar(tela.pedirResgate, { ...PEDIDO, caixa: { link } });
    const link = linkRecebido();
    m.rpc.brizu_abrir_pedido_de_resgate = { error: { code: "57014" } };
    expect((await pelo()).ok).toBe(false);
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    expect(await pelo()).toMatchObject({ ok: true, confirmado: true });
    expect((await pelo()).ok).toBe(false);
  });

  it("e-mail que não saiu: o pedido é desfeito e não conta no teto", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    m.emailOk = false;
    expect((await chamar(tela.pedirResgate, PEDIDO)).ok).toBe(false);
    expect(args("brizu_desistir_do_resgate_sem_envio")).toEqual({
      _id: args("brizu_abrir_pedido_de_resgate")!._id,
    });
  });

  it("ataque: endereços que caem na mesma caixa somam: ela recebe no máximo 5, e o pedido recusado é desfeito", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    let ultimo;
    for (let i = 0; i < 6; i++) {
      ultimo = await chamar(tela.pedirResgate, {
        ...PEDIDO,
        caixa: { emailNovo: `no.va+${i}@gmail.com` },
      });
    }
    expect(ultimo).toMatchObject({ ok: false });
    expect(ultimo!.mensagem).toContain("Continuar por aqui");
    expect(m.emails).toHaveLength(5);
    expect(pedidas().at(-1)).toBe("brizu_desistir_do_resgate_sem_envio");
  });

  it("ataque: a tela não escolhe a caixa como provada", async () => {
    m.rpc.brizu_abrir_pedido_de_resgate = { data: true };
    await chamar(tela.pedirResgate, {
      ...PEDIDO,
      caixa: { emailNovo: "nova@exemplo.com", provada: true },
      _caixa_provada: true,
    });
    expect(args("brizu_abrir_pedido_de_resgate")!._caixa_provada).toBe(false);
  });

  it("código errado não confirma", async () => {
    m.rpc.brizu_confirmar_pedido_de_resgate = { data: false };
    expect(await chamar(tela.confirmarPedidoDeResgate, { id: R, codigo: "123456" })).toMatchObject({
      ok: false,
    });
    m.rpc.brizu_confirmar_pedido_de_resgate = { data: true };
    expect(await chamar(tela.confirmarPedidoDeResgate, { id: R, codigo: "123456" })).toEqual({
      ok: true,
    });
  });
});

describe("“não fui eu”", () => {
  const token = async (quem = DONA) => (await linkDeCancelar(R, quem)).split("#")[1]!;

  it("o link vale para a pessoa e o resgate dele; trocar qualquer parte invalida", async () => {
    const certo = await token();
    expect(await lerTokenDeCancelar(certo)).toEqual({ resgate: R, quem: DONA });
    const assinatura = certo.split(".")[2]!;
    for (const falso of [
      `${R}.${OUTRA}.${assinatura}`,
      `${OUTRA}.${DONA}.${assinatura}`,
      `${R}.${DONA}.${"0".repeat(64)}`,
      `${R}.${DONA}.`,
      `${R}.${DONA}`,
      `${certo}.x`,
      "",
    ]) {
      expect(await lerTokenDeCancelar(falso), falso).toBeNull();
    }
  });

  it("link falso não chega ao banco; o certo diz quem cancelou", async () => {
    expect((await chamar(tela.cancelarResgatePeloAviso, { token: "lixo" })).ok).toBe(false);
    expect(m.chamadas).toEqual([]);
    m.rpc.brizu_cancelar_resgate_pelo_aviso = { data: true };
    expect(await chamar(tela.cancelarResgatePeloAviso, { token: await token() })).toEqual({
      ok: true,
      cancelou: true,
    });
    expect(args("brizu_cancelar_resgate_pelo_aviso")).toEqual({ _id: R, _quem: DONA });
  });
});

describe("os avisos", () => {
  const dados = {
    resgate: R,
    para: DONA,
    libera_em: "2027-01-05T15:00:00Z",
    conta: "Ana www.golpe.example",
  };

  it("à conta, à sócia e à plataforma: cada um com o seu link, a data e o que trava", async () => {
    for (const papel of ["email", "socia", "plataforma"]) {
      const t = (await montarAvisoDeResgate("resgate.em_espera", { ...dados, papel }))!;
      expect(t.text).toContain(`/auth/cancelar-resgate#${R}.${DONA}.`);
      expect(t.text).toContain("05/01/2027");
      expect(t.text).not.toContain("www.golpe.example");
    }
  });

  it("cancelado e concluído têm texto; tipo ou dado estranho não vira e-mail", async () => {
    expect(await montarAvisoDeResgate("resgate.cancelado", {})).not.toBeNull();
    const fim = await montarAvisoDeResgate("resgate.concluido", {
      papel: "socia",
      trava_ate: "2027-01-08T15:00:00Z",
      conta: null,
    });
    expect(fim!.text).toContain("08/01/2027 às 12:00 (horário de Brasília)");
    expect(await montarAvisoDeResgate("resgate.em_espera", {})).toBeNull();
    expect(await montarAvisoDeResgate("outro", {})).toBeNull();
  });
});

describe("a rotina de um minuto", () => {
  const mensagem = (canal: string, extra = {}) => ({
    id: `m-${canal}`,
    canal,
    resgate: R,
    conta: DONA,
    telefone: canal === "telefone" ? "5511987654321" : null,
    email: null as string | null,
    libera_em: "2027-01-05T15:00:00Z",
    ...extra,
  });
  const registros = () =>
    m.chamadas
      .filter(([n]) => n === "brizu_registrar_mensagem_do_resgate")
      .map(([, a]) => a!._enviada);

  it("WhatsApp e aparelho saem com o link de cancelar", async () => {
    m.rpc.brizu_tarefas_do_resgate = {
      data: { mensagens: [mensagem("telefone"), mensagem("aparelhos")], links: [] },
    };
    await cuidarDosResgates();
    expect(m.whatsapp.mock.calls[0]!.slice(0, 2)).toEqual(["plataforma-otp", "5511987654321"]);
    expect(m.whatsapp.mock.calls[0]![2]).toContain("/auth/cancelar-resgate#");
    expect(m.push.mock.calls[0]![1].url).toMatch(/^\/auth\/cancelar-resgate#/);
    expect(registros()).toEqual([true, true]);
  });

  it("falha, aparelho que não recebeu ou instância de loja contam como não enviados, e um não segura o outro", async () => {
    m.rpc.brizu_tarefas_do_resgate = {
      data: { mensagens: [mensagem("telefone"), mensagem("aparelhos")], links: [] },
    };
    m.whatsapp.mockRejectedValue(new Error("fora"));
    m.push.mockResolvedValue({ configured: true, subscriptions: 0, sent: 0, failed: 0 });
    await cuidarDosResgates();
    expect(registros()).toEqual([false, false]);
    m.chamadas = [];
    m.whatsapp.mockReset();
    m.instancia = "dz23_000000000000400080000000_r2";
    await cuidarDosResgates();
    expect(m.whatsapp).not.toHaveBeenCalled();
    expect(registros()[0]).toBe(false);
  });

  it("o link de criar a senha vai só ao e-mail novo, e o banco guarda só o resumo", async () => {
    m.rpc.brizu_tarefas_do_resgate = {
      data: { mensagens: [], links: [{ id: R, para: "nova@exemplo.com" }] },
    };
    m.rpc.brizu_gravar_link_do_resgate = { data: true };
    await cuidarDosResgates();
    const token = /#([0-9a-f]{64})/.exec(m.emails[0]!.text)![1]!;
    expect(m.emails[0]!.to).toBe("nova@exemplo.com");
    expect(args("brizu_gravar_link_do_resgate")!._link_hash).toBe(await resumoDoLink(token));
    expect(JSON.stringify(m.chamadas)).not.toContain(token);
    expect(pedidas()).toContain("brizu_link_do_resgate_enviado");
  });

  it("avisa o e-mail que saiu da conta, e a falha do provedor volta para a fila", async () => {
    m.rpc.brizu_tarefas_do_resgate = {
      data: { mensagens: [mensagem("email_saiu", { email: "velha@exemplo.com" })], links: [] },
    };
    await cuidarDosResgates();
    m.emailOk = false;
    await cuidarDosResgates();
    expect(m.emails.map((e) => e.to)).toEqual(["velha@exemplo.com", "velha@exemplo.com"]);
    expect(registros()).toEqual([true, false]);
  });

  it("banco que não gravou o resumo não manda link; envio recusado não marca como enviado", async () => {
    m.rpc.brizu_tarefas_do_resgate = {
      data: { mensagens: [], links: [{ id: R, para: "nova@exemplo.com" }] },
    };
    m.rpc.brizu_gravar_link_do_resgate = { data: false };
    await cuidarDosResgates();
    expect(m.emails).toEqual([]);
    m.rpc.brizu_gravar_link_do_resgate = { data: true };
    m.emailOk = false;
    await cuidarDosResgates();
    expect(pedidas()).not.toContain("brizu_link_do_resgate_enviado");
  });
});

describe("criar a senha", () => {
  const token = "a".repeat(64);
  const aberto = {
    id: R,
    conta: DONA,
    email_novo: "nova@exemplo.com",
    segredo: "s1",
  };

  it("troca e-mail e senha e fecha; o aviso à caixa antiga é da rotina", async () => {
    m.rpc.brizu_abrir_conclusao_do_resgate = { data: aberto };
    m.rpc.brizu_fechar_resgate = { data: true };
    expect(await chamar(tela.concluirResgate, { token, senha: "senha-nova-1" })).toEqual({
      ok: true,
    });
    expect(m.auth).toHaveBeenCalledWith(DONA, {
      email: "nova@exemplo.com",
      password: "senha-nova-1",
      email_confirm: true,
      user_metadata: { brizu_liberacao: "s1" },
    });
    expect(args("brizu_fechar_resgate")).toEqual({ _id: R });
    expect(m.emails).toEqual([]);
  });

  it("ataque: chamada direta com senha vazada é recusada antes de usar o link", async () => {
    m.rpc.brizu_abrir_conclusao_do_resgate = { data: aberto };
    m.vazada.mockResolvedValue(true);
    expect(await chamar(tela.concluirResgate, { token, senha: "password1" })).toEqual({
      ok: false,
      mensagem: "Senha vazada.",
    });
    expect(pedidas()).not.toContain("brizu_abrir_conclusao_do_resgate");
    expect(m.auth).not.toHaveBeenCalled();
  });

  it("link morto não toca na conta", async () => {
    expect(await chamar(tela.concluirResgate, { token, senha: "senha-nova-1" })).toMatchObject({
      ok: false,
      linkMorto: true,
    });
    expect(m.auth).not.toHaveBeenCalled();
  });

  it("Auth recusou: não fecha, e a pessoa pode tentar outra senha com o mesmo link", async () => {
    m.rpc.brizu_abrir_conclusao_do_resgate = { data: aberto };
    m.auth.mockResolvedValue({ error: { code: "weak_password" } });
    const r = await chamar(tela.concluirResgate, { token, senha: "senha-nova-1" });
    expect(r).toEqual({ ok: false, mensagem: "Senha fraca. Escolha outra." });
    expect(pedidas()).not.toContain("brizu_fechar_resgate");
    expect(m.emails).toEqual([]);
  });

  it("fechamento que falhou não assusta a pessoa: a rotina termina", async () => {
    m.rpc.brizu_abrir_conclusao_do_resgate = { data: aberto };
    m.rpc.brizu_fechar_resgate = { error: { code: "57014" } };
    expect(await chamar(tela.concluirResgate, { token, senha: "senha-nova-1" })).toEqual({
      ok: true,
    });
  });
});
