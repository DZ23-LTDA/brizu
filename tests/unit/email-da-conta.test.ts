import { beforeEach, describe, expect, it, vi } from "vitest";

/** 3378: o servidor decide; a resposta não diz se o e-mail é de outra conta. */
const m = vi.hoisted(() => ({
  conta: "u1",
  claims: {} as Record<string, unknown>,
  permitido: true,
  /** quantas vezes cada balde foi usado, com o limite de verdade */
  usos: new Map<string, number>(),
  rpc: vi.fn(),
  liberacao: vi.fn(),
  /** brizu_liberar_pelo_numero: null = pode na hora */
  recusa: null as { a_confirmar: true } | null,
  desconhecido: false,
  semPorta: false,
  atualizar: vi.fn(),
  enviar: vi.fn(),
  vazada: vi.fn(),
}));
vi.mock("@/lib/conta/senha-vazada", () => ({
  MENSAGEM_SENHA_VAZADA: "vazada",
  senhaVazada: m.vazada,
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const montada = {
      middleware: () => montada,
      validator: (v: (d: unknown) => unknown) => ({
        handler: (h: (a: unknown) => unknown) => (a: { data: unknown }) =>
          h({ data: v(a.data), context: { userId: m.conta, claims: m.claims } }),
      }),
    };
    return montada;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string, limite: number) => {
    const n = (m.usos.get(chave) ?? 0) + 1;
    m.usos.set(chave, n);
    return { allowed: m.permitido && n <= limite };
  },
}));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: () => "segredo-de-teste-com-32-caracteres",
}));
const rpc = async (nome: string, args: unknown) => {
  if (nome === "brizu_devolver_tentativa") {
    const [chave] = (args as { _chaves: string[] })._chaves;
    m.usos.set(chave!, Math.max(0, (m.usos.get(chave!) ?? 0) - 1));
    return { data: null, error: null };
  }
  if (nome === "brizu_conta_ficou_sem_porta") return { data: m.semPorta, error: null };
  if (nome === "brizu_liberar_primeiro_email") return m.liberacao(args);
  if (nome !== "brizu_liberar_pelo_numero") return m.rpc(nome, args);
  return m.desconhecido
    ? { data: null, error: { code: "42501", message: "aparelho_desconhecido" } }
    : { data: m.recusa, error: null };
};
vi.mock("@/lib/email/send.server", () => ({ sendEmail: m.enviar }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string, args: unknown) => rpc(nome, args),
    auth: { admin: { updateUserById: m.atualizar } },
  },
}));

const { pedirEmailDaConta, confirmarEmailDaConta } =
  await import("@/lib/conta/email-da-conta.functions");
const agora = () => ({ amr: [{ method: "otp", timestamp: Math.floor(Date.now() / 1000) }] });
const pedir = () => pedirEmailDaConta({ data: { email: " Ana@Exemplo.test " } });
const confirmar = (senha = "uma-senha-1") =>
  confirmarEmailDaConta({ data: { prova: { codigo: "123456" }, senha } });
const confirmarPeloLink = (link: string) =>
  confirmarEmailDaConta({ data: { prova: { link }, senha: "uma-senha-1" } });
/** o link do último e-mail que saiu */
const linkRecebido = () =>
  /\/auth\/email-da-conta#(\S+)/.exec(m.enviar.mock.calls.at(-1)![0].text)![1]!;

beforeEach(() => {
  vi.clearAllMocks();
  m.liberacao.mockResolvedValue({ data: "s1", error: null });
  m.claims = agora();
  m.permitido = true;
  m.usos.clear();
  m.conta = "u1";
  m.recusa = null;
  m.desconhecido = false;
  m.semPorta = false;
  m.rpc.mockResolvedValue({ data: "enviar", error: null });
  m.enviar.mockResolvedValue({ ok: true });
  m.atualizar.mockResolvedValue({ error: null });
  m.vazada.mockResolvedValue(false);
});

describe("pedir o código", () => {
  it("manda o código à caixa, grava só o resumo e não o põe no assunto", async () => {
    await expect(pedir()).resolves.toEqual({ ok: true });
    const { to, subject, text } = m.enviar.mock.calls[0]![0];
    const codigo = /\b\d{6}\b/.exec(text)![0];
    expect(to).toBe("ana@exemplo.test");
    expect(subject).not.toContain(codigo);
    const args = m.rpc.mock.calls[0]![1];
    expect(args).toMatchObject({ _user_id: "u1", _email: "ana@exemplo.test" });
    expect(args._codigo_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("e-mail de outra conta: a resposta é igual, e a caixa recebe o aviso sem código", async () => {
    const livre = await pedir();
    m.rpc.mockResolvedValue({ data: "ja_existe", error: null });
    await expect(pedir()).resolves.toEqual(livre);
    const { text } = m.enviar.mock.calls[1]![0];
    expect(text).toContain("já tem uma conta");
    expect(text).not.toMatch(/\b\d{6}\b/);
  });

  it.each([
    ["sessão antiga", () => (m.claims = { amr: [{ timestamp: 1 }] })],
    ["muitas tentativas", () => (m.permitido = false)],
    ["banco fora", () => m.rpc.mockResolvedValue({ data: null, error: { code: "57014" } })],
    ["conta que já tem e-mail", () => m.rpc.mockResolvedValue({ data: "nao_se_aplica" })],
    ["pedido repetido", () => m.rpc.mockResolvedValue({ data: "aguarde" })],
  ])("%s: não envia nada", async (_nome, preparar) => {
    preparar();
    await expect(pedir()).resolves.toMatchObject({ ok: false });
    expect(m.enviar).not.toHaveBeenCalled();
  });
});

describe("confirmar", () => {
  it("grava o e-mail que o banco devolveu, não um que venha da tela", async () => {
    m.rpc.mockResolvedValue({ data: "ana@exemplo.test", error: null });
    await expect(confirmar()).resolves.toEqual({ ok: true });
    // uma chamada só, com os dois: separados, o Auth cria o login por e-mail antes de trocar o endereço, e a trava das
    // credenciais (20261124003572) recusa a conclusão pelo número
    expect(m.atualizar).toHaveBeenCalledTimes(1);
    expect(m.atualizar).toHaveBeenCalledWith("u1", {
      email: "ana@exemplo.test",
      password: "uma-senha-1",
      email_confirm: true,
      user_metadata: { brizu_liberacao: "s1" },
    });
    expect(m.liberacao).toHaveBeenCalledWith({ _user_id: "u1", _email: "ana@exemplo.test" });
  });

  it.each([
    ["código errado", () => m.rpc.mockResolvedValue({ data: null, error: null })],
    ["sessão antiga", () => (m.claims = {})],
    ["muitas tentativas", () => (m.permitido = false)],
  ])("%s: a conta não muda", async (_nome, preparar) => {
    preparar();
    await expect(confirmar()).resolves.toMatchObject({ ok: false });
    expect(m.atualizar).not.toHaveBeenCalled();
  });

  it("ataque: senha vazada direto na função é recusada, e o código continua valendo", async () => {
    m.vazada.mockResolvedValue(true);
    await expect(confirmar()).resolves.toEqual({ ok: false, mensagem: "vazada" });
    expect(m.vazada).toHaveBeenCalledWith("uma-senha-1");
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.atualizar).not.toHaveBeenCalled();
  });

  it("ataque: senha de 7 direto na função nem chega ao banco", () => {
    expect(() => confirmar("1234567")).toThrow("Use pelo menos 8 caracteres.");
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["o banco não liberou", { data: null, error: null }],
    ["o banco falhou", { data: null, error: { code: "57014" } }],
  ])("%s: não chama o Auth", async (_nome, resposta) => {
    m.rpc.mockResolvedValue({ data: "ana@exemplo.test", error: null });
    m.liberacao.mockResolvedValue(resposta);
    await expect(confirmar()).resolves.toMatchObject({ ok: false });
    expect(m.atualizar).not.toHaveBeenCalled();
  });

  it("o Auth recusou: não diz que guardou", async () => {
    m.rpc.mockResolvedValue({ data: "ana@exemplo.test", error: null });
    m.atualizar.mockResolvedValue({ error: { code: "email_exists" } });
    await expect(confirmar()).resolves.toMatchObject({ ok: false });
  });
});

// 3447: quem herdou o número não põe o próprio e-mail na conta da pessoa de antes
describe("aparelho novo numa conta só de WhatsApp", () => {
  it("ataque: aparelho a confirmar é recusado, e nada é enviado nem trocado", async () => {
    m.recusa = { a_confirmar: true };
    const r = await pedir();
    expect(r).toMatchObject({ ok: false });
    expect((r as { mensagem: string }).mensagem).toContain("ainda não foi confirmado");
    await expect(confirmar()).resolves.toMatchObject({ ok: false });
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.enviar).not.toHaveBeenCalled();
    expect(m.atualizar).not.toHaveBeenCalled();
  });

  it("navegador que não guarda nada: diz o que fazer", async () => {
    m.desconhecido = true;
    expect(((await pedir()) as { mensagem: string }).mensagem).toContain("aba anônima");
    expect(m.enviar).not.toHaveBeenCalled();
  });

  it("quem perdeu o número por “não fui eu” não precisa entrar de novo: não há por onde", async () => {
    m.claims = { amr: [{ timestamp: 1 }] };
    await expect(pedir()).resolves.toMatchObject({ ok: false, reautenticar: true });
    m.semPorta = true;
    await expect(pedir()).resolves.toEqual({ ok: true });
  });
});

// item 1.305: quem não provou nada não gasta a cota de quem provou
describe("cotas do e-mail", () => {
  it("ataque: aparelho recusado insiste em laço, e quem é da conta ainda pede o código", async () => {
    m.claims = { ...agora(), session_id: "invasor" };
    m.recusa = { a_confirmar: true };
    for (let i = 0; i < 40; i++) {
      await pedir();
      await confirmar();
    }
    expect([...m.usos.keys()]).toEqual(["email-da-conta:sessao:invasor"]);
    m.claims = { ...agora(), session_id: "dona" };
    m.recusa = null;
    await expect(pedir()).resolves.toEqual({ ok: true });
  });

  it("ataque: contas de estranhos esgotam a caixa. Ela não recebe mais que 5 por dia, e a pessoa termina pelo link", async () => {
    for (let i = 0; i < 8; i++) {
      m.conta = `estranho${i}`;
      const r = await pedir();
      if (i < 5) expect(r).toEqual({ ok: true });
      else
        expect(r).toMatchObject({
          ok: false,
          mensagem: expect.stringContaining("Continuar por aqui"),
        });
    }
    expect(m.enviar).toHaveBeenCalledTimes(5);
    m.conta = "ana";
    await expect(confirmarPeloLink(linkRecebido())).resolves.toEqual({ ok: true });
    // o e-mail vai para a conta de quem abriu o link, nunca para a de quem pediu
    expect(m.atualizar).toHaveBeenCalledTimes(1);
    expect(m.atualizar.mock.calls[0]![0]).toBe("ana");
    expect(m.atualizar.mock.calls[0]![1]).toMatchObject({ email: "ana@exemplo.test" });
  });

  it("ataque: endereços que caem na mesma caixa somam, e o endereço não fica escrito na chave", async () => {
    for (let i = 0; i < 6; i++) {
      m.conta = `c${i}`;
      await pedirEmailDaConta({ data: { email: `ana+${i}@exemplo.test` } });
    }
    expect(m.enviar).toHaveBeenCalledTimes(5);
    expect([...m.usos.keys()].join()).not.toContain("exemplo.test");
  });

  it("a caixa cheia responde igual com o e-mail livre e com o de outra conta", async () => {
    const respostas = [];
    for (const caso of ["enviar", "ja_existe"]) {
      m.usos.clear();
      m.rpc.mockResolvedValue({ data: caso, error: null });
      const vistas = [];
      for (let i = 0; i < 6; i++) {
        m.conta = `c${i}`;
        vistas.push(await pedir());
      }
      respostas.push(vistas);
    }
    expect(respostas[0]).toEqual(respostas[1]);
    expect(m.enviar).toHaveBeenCalledTimes(10);
  });

  it("e-mail que não saiu não gasta a caixa", async () => {
    m.enviar.mockResolvedValue({ ok: false });
    for (let i = 0; i < 6; i++) {
      m.conta = `c${i}`;
      await expect(pedir()).resolves.toMatchObject({ ok: false });
    }
    m.enviar.mockResolvedValue({ ok: true });
    m.conta = "ana";
    await expect(pedir()).resolves.toEqual({ ok: true });
  });

  it("pedido que o banco não aceitou não gasta a caixa", async () => {
    for (const caso of ["nao_se_aplica", "aguarde"]) {
      m.rpc.mockResolvedValue({ data: caso, error: null });
      await pedir();
    }
    expect([...m.usos.keys()].filter((k) => k.includes("caixa"))).toEqual([]);
  });
});

describe("pelo link do e-mail", () => {
  it("serve uma vez, e não passa pelo código de quem pediu", async () => {
    await pedir();
    const link = linkRecebido();
    m.rpc.mockClear();
    await expect(confirmarPeloLink(link)).resolves.toEqual({ ok: true });
    expect(m.rpc).not.toHaveBeenCalled();
    await expect(confirmarPeloLink(link)).resolves.toMatchObject({ ok: false });
    expect(m.atualizar).toHaveBeenCalledTimes(1);
  });

  it("ataque: link em aparelho a confirmar é recusado sem gastar o link", async () => {
    await pedir();
    const link = linkRecebido();
    m.recusa = { a_confirmar: true };
    await expect(confirmarPeloLink(link)).resolves.toMatchObject({ ok: false });
    m.recusa = null;
    await expect(confirmarPeloLink(link)).resolves.toEqual({ ok: true });
  });

  it("ataque: conta que já tem e-mail não o troca por aqui: o banco não libera", async () => {
    await pedir();
    m.liberacao.mockResolvedValue({ data: null, error: null });
    await expect(confirmarPeloLink(linkRecebido())).resolves.toMatchObject({ ok: false });
    expect(m.atualizar).not.toHaveBeenCalled();
  });

  it("o Auth falhou: o mesmo link termina na segunda tentativa, e só uma vez", async () => {
    await pedir();
    const link = linkRecebido();
    m.atualizar.mockResolvedValueOnce({ error: { code: "weak_password" } });
    await expect(confirmarPeloLink(link)).resolves.toMatchObject({ ok: false });
    await expect(confirmarPeloLink(link)).resolves.toEqual({ ok: true });
    await expect(confirmarPeloLink(link)).resolves.toMatchObject({ ok: false });
  });

  it("quem já tem conta recebe o aviso sem link de confirmar", async () => {
    m.rpc.mockResolvedValue({ data: "ja_existe", error: null });
    await pedir();
    expect(m.enviar.mock.calls[0]![0].text).not.toContain("#");
  });
});
