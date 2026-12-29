import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// R48: o código do WhatsApp prova o telefone ANTES de a sessão existir, e nunca
// sai pela instância de uma loja.

const m = vi.hoisted(() => ({
  chamadas: [] as string[],
  rpc: { data: "confirmado" as string | null, error: null as { code: string } | null },
  papel: { data: false as boolean | null, error: null as { code: string } | null },
  entrada: { data: null as unknown, error: null as { code: string } | null },
  registro: { data: true as boolean | null, error: null as { code: string } | null },
  confirmada: { data: null as unknown, error: null },
  vazia: { data: null as unknown, error: null },
  permitido: true,
  emails: [] as { to: string; subject: string; text: string }[],
  emailOk: true,
  consumidas: [{ id: "otp-1" }] as { id: string }[],
  reservadas: [{ id: "otp-1" }] as { id: string }[],
  instancia: "plataforma",
  aparelhoNovo: { data: false as boolean | null, error: null as { code: string } | null },
  push: vi.fn(),
  createUser: vi.fn(),
  sendText: vi.fn(),
  gravados: [] as string[],
  tabelas: [] as string[],
  links: [] as string[],
  pedidos: [] as { _segredo: string; _codigo_hash: string; _pedido: string }[],
  codigoGuardado: null as string | null,
  recuperando: { data: null, error: null } as { data: unknown; error: unknown },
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
vi.mock("@/lib/conta/turnstile.server", () => ({ verificarTurnstile: async () => ({ ok: true }) }));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (e: { to: string; subject: string; text: string }) => {
    m.emails.push(e);
    return { ok: m.emailOk };
  },
}));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToUser: m.push }));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendText: m.sendText }));
vi.mock("@/lib/config/ambiente.server", () => ({
  ehProducao: () => false,
  lerAmbiente: (nome: string) =>
    ({
      OTP_HMAC_SECRET: "segredo-de-teste-com-32-caracteres",
      OTP_WA_INSTANCE: m.instancia,
      SUPABASE_URL: "http://auth",
      SUPABASE_PUBLISHABLE_KEY: "publica",
    })[nome],
}));

const hash = createHmac("sha256", "segredo-de-teste-com-32-caracteres")
  .update("5511977770001:123456")
  .digest("hex");

vi.mock("@/integrations/supabase/client.server", () => {
  const consulta = (tabela: string) => {
    m.tabelas.push(tabela);
    let consumo = false;
    let reserva = false;
    const q: Record<string, unknown> = {};
    for (const nome of ["select", "eq", "is", "order", "limit", "gte", "lt", "or"])
      q[nome] = () => q;
    q["insert"] = () => {
      m.gravados.push(tabela);
      return q;
    };
    q["update"] = (v: Record<string, unknown>) => {
      consumo = "consumed_at" in v;
      reserva = "attempts" in v;
      return q;
    };
    q["maybeSingle"] = async () => ({
      data: {
        id: "otp-1",
        attempts: 0,
        code_hash: m.codigoGuardado ?? hash,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
      error: null,
    });
    q["then"] = (ok: (r: unknown) => unknown) =>
      Promise.resolve(
        // uma loja que gravou o nome da plataforma como seu não derruba o login (R64, A1)
        tabela === "shops"
          ? { data: [{ id: "loja-atacante" }], error: null }
          : { data: consumo ? m.consumidas : reserva ? m.reservadas : [], error: null, count: 0 },
      ).then(ok);
    return q;
  };
  return {
    supabaseAdmin: {
      from: consulta,
      rpc: async (nome: string, args: unknown) => {
        // o limite de taxa real roda por cima deste simulado
        if (nome === "rate_limit_check")
          return {
            data: [{ allowed: m.permitido, current_count: 1, retry_after: 0 }],
            error: null,
          };
        if (nome === "brizu_whatsapp_de_quem_administra") {
          m.chamadas.push("papel");
          return m.papel;
        }
        if (nome === "brizu_entrada_whatsapp") {
          m.chamadas.push("conta");
          m.pedidos.push(args as { _segredo: string; _codigo_hash: string; _pedido: string });
          return m.entrada;
        }
        if (nome === "brizu_aparelho_novo_na_conta") {
          m.chamadas.push("aparelho");
          return m.aparelhoNovo;
        }
        if (nome === "brizu_sessao_em_recuperacao") return m.recuperando;
        if (nome === "brizu_registrar_link_do_servidor") {
          m.chamadas.push("registro-do-link");
          return m.registro;
        }
        if (nome === "brizu_confirmar_entrada") return m.confirmada;
        if (nome === "brizu_comecar_conta_vazia") return m.vazia;
        if (nome === "brizu_conta_do_whatsapp")
          return { data: "wa_5511977770001@dz23.local", error: null };
        m.chamadas.push(`rpc:${nome}:${JSON.stringify(args)}`);
        return m.rpc;
      },
      auth: {
        admin: {
          createUser: m.createUser,
          generateLink: async ({ email }: { email: string }) => {
            m.links.push(email);
            return {
              data: { user: { id: "u1" }, properties: { hashed_token: "t" } },
              error: null,
            };
          },
        },
      },
    },
  };
});
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      verifyOtp: async () => {
        m.chamadas.push("sessao");
        return { data: { session: { access_token: "a", refresh_token: "r" } }, error: null };
      },
    },
  }),
}));

const { comecarContaVazia, confirmarEntradaPorEmail, sendWhatsAppOtp, verifyWhatsAppOtp } =
  await import("@/lib/conta/auth-otp.functions");
const abre = (email: string) => ({ data: { situacao: "abre", email }, error: null });
const verificar = () => verifyWhatsAppOtp({ data: { phone: "11977770001", code: "123456" } });
const SEM_SESSAO = { ok: false, error: "falha ao criar sessão" };
const PROVA = 'rpc:brizu_confirmar_telefone_whatsapp:{"_user_id":"u1","_fone":"5511977770001"}';

beforeEach(() => {
  m.chamadas.length = 0;
  m.rpc = { data: "confirmado", error: null };
  m.papel = { data: false, error: null };
  m.entrada = abre("wa_5511977770001@dz23.local");
  m.registro = { data: true, error: null };
  m.confirmada = { data: null, error: null };
  m.vazia = { data: null, error: null };
  m.aparelhoNovo = { data: false, error: null };
  m.push.mockReset().mockResolvedValue(undefined);
  m.permitido = true;
  m.emails.length = 0;
  m.emailOk = true;
  m.pedidos.length = 0;
  m.consumidas = [{ id: "otp-1" }];
  m.reservadas = [{ id: "otp-1" }];
  m.instancia = "plataforma";
  m.createUser.mockReset().mockResolvedValue({ data: {}, error: null });
  m.sendText.mockReset();
  m.gravados.length = 0;
  m.tabelas.length = 0;
  m.links.length = 0;
  m.codigoGuardado = null;
  m.recuperando = { data: null, error: null };
});

describe("entrada por código do WhatsApp", () => {
  it("prova o telefone antes de criar a sessão, sem pôr o número na criação da conta", async () => {
    await expect(verificar()).resolves.toMatchObject({ ok: true, access_token: "a" });
    expect(m.chamadas).toEqual(["papel", "conta", "registro-do-link", PROVA, "sessao", "aparelho"]);
    expect(m.createUser.mock.calls[0]?.[0]).not.toHaveProperty("phone");
    expect(m.push).not.toHaveBeenCalled();
  });

  it("ATAQUE: o link sem registro contaria como e-mail provado: sem sessão (3577)", async () => {
    m.registro = { data: null, error: { code: "57014" } };
    await expect(verificar()).resolves.toEqual({ ok: false, error: "falha ao criar sessão" });
    expect(m.chamadas).not.toContain("sessao");
  });

  it("conta em recuperação: diz quando tentar; sem saber, não abre (3577)", async () => {
    m.recuperando = { data: "sessao-dela", error: null };
    await expect(verificar()).resolves.toEqual({
      ok: false,
      error: expect.stringContaining("recuperação de senha em andamento"),
    });
    m.recuperando = { data: null, error: { code: "57014" } };
    await expect(verificar()).resolves.toEqual({ ok: false, error: "falha ao criar sessão" });
    expect(m.chamadas).not.toContain("sessao");
  });

  it("aparelho novo na conta: os que ela já usa perguntam “foi você?”, e falha no aviso não impede a entrada", async () => {
    m.aparelhoNovo = { data: true, error: null };
    await expect(verificar()).resolves.toMatchObject({ ok: true });
    expect(m.push.mock.calls).toEqual([
      ["u1", expect.objectContaining({ title: "Foi você?", url: "/app" })],
    ]);
    m.push.mockRejectedValue(new Error("fora"));
    await expect(verificar()).resolves.toMatchObject({ ok: true });
    m.aparelhoNovo = { data: null, error: { code: "57014" } };
    await expect(verificar()).resolves.toMatchObject({ ok: true });
    expect(m.push).toHaveBeenCalledTimes(2);
  });

  it.each([["numero_de_outra_conta"], ["numero_sem_prova"]])(
    "%s: entra mesmo sem a prova",
    async (resposta) => {
      m.rpc = { data: resposta, error: null };
      await expect(verificar()).resolves.toMatchObject({ ok: true });
    },
  );

  it.each([
    ["sem_desarme", null],
    // 20261124003588: o desarme que falha agora vem como erro, e o banco desfaz tudo
    [null, { code: "55000" }],
    [null, { code: "57014" }],
  ])("falha fechada (%s): sem sessão", async (data, error) => {
    m.rpc = { data, error };
    await expect(verificar()).resolves.toEqual(SEM_SESSAO);
    expect(m.chamadas).not.toContain("sessao");
  });

  it("a falha gastou o código: a pessoa pede outro logo em seguida, e entra", async () => {
    m.rpc = { data: null, error: { code: "55000" } };
    await expect(verificar()).resolves.toEqual(SEM_SESSAO);
    await expect(sendWhatsAppOtp({ data: { phone: "11977770001" } })).resolves.toMatchObject({
      ok: true,
    });
    expect(m.sendText).toHaveBeenCalledTimes(1);
    m.rpc = { data: "confirmado", error: null };
    await expect(verificar()).resolves.toMatchObject({ ok: true });
  });

  // R64, crítico: quem herdou o número de quem administra um estabelecimento tem o código certo
  const RECUSA = {
    ok: false,
    code: "CONTA_COM_PAPEL",
    error: "Por segurança, quem administra um estabelecimento entra com e-mail e senha.",
  };
  it("conta de quem administra: recusa antes de tocar na conta, sem link, prova nem sessão", async () => {
    m.papel = { data: true, error: null };
    await expect(verificar()).resolves.toEqual(RECUSA);
    expect(m.chamadas).toEqual(["papel"]);
    expect(m.createUser).not.toHaveBeenCalled();
  });

  it("papel ganho no meio do login: o banco recusa na confirmação, e não há sessão", async () => {
    m.rpc = { data: "conta_com_papel", error: null };
    await expect(verificar()).resolves.toEqual(RECUSA);
    expect(m.chamadas).toEqual(["papel", "conta", "registro-do-link", PROVA]);
  });

  it.each([
    [null, null],
    [null, { code: "57014" }],
  ])("sem conseguir conferir o papel, não entra", async (data, error) => {
    m.papel = { data, error };
    await expect(verificar()).resolves.toEqual(SEM_SESSAO);
    expect(m.createUser).not.toHaveBeenCalled();
  });

  // 3378: a conta que já trocou o endereço interno pelo e-mail verdadeiro continua sendo a mesma
  it("conta com e-mail verdadeiro: abre ela, sem criar outra", async () => {
    m.entrada = abre("ana@exemplo.test");
    await expect(verificar()).resolves.toMatchObject({ ok: true });
    expect(m.createUser).not.toHaveBeenCalled();
    expect(m.links).toEqual(["ana@exemplo.test"]);
  });

  it.each([
    [null, null],
    [null, { code: "57014" }],
  ])("sem saber qual conta abrir, não entra nem cria", async (data, error) => {
    m.entrada = { data, error };
    await expect(verificar()).resolves.toEqual(SEM_SESSAO);
    expect(m.createUser).not.toHaveBeenCalled();
    expect(m.links).toEqual([]);
  });

  it("código errado: a resposta não diz se o número é de quem administra", async () => {
    m.papel = { data: true, error: null };
    m.reservadas = [];
    await expect(verificar()).resolves.toEqual({ ok: false, error: "código inválido" });
    expect(m.chamadas).toEqual([]);
  });

  it("código já consumido por outro pedido ao mesmo tempo: sem sessão", async () => {
    m.consumidas = [];
    await expect(verificar()).resolves.toEqual({ ok: false, error: "código inválido" });
    expect(m.chamadas).toEqual([]);
  });
});

// 3447: quem herdou o número de uma conta com e-mail tem o código do WhatsApp certo
describe("conta com e-mail em aparelho novo", () => {
  const PEDIDO = "11111111-1111-4111-8111-111111111111";
  const SEGREDO = "a".repeat(64);
  beforeEach(() => {
    m.entrada = {
      data: { situacao: "confirma", email: "ana@exemplo.test", conta: "u9" },
      error: null,
    };
  });

  it("ataque: não abre sessão nem mostra o e-mail inteiro; o código vai só para a caixa", async () => {
    const r = await verificar();
    expect(r).toMatchObject({ ok: false, code: "CONFIRME_O_EMAIL", email: "a•••@e•••.test" });
    expect(m.chamadas).toEqual(["papel", "conta"]);
    expect(m.links).toEqual([]);
    expect(m.emails.map((e) => e.to)).toEqual(["ana@exemplo.test"]);
    const codigo = /\b\d{6}\b/.exec(m.emails[0]!.text)![0];
    expect(m.emails[0]!.subject).not.toContain(codigo);
    expect(JSON.stringify([r, m.pedidos])).not.toContain(codigo);
    // o resumo gravado é o do código que saiu, preso a este pedido
    expect(m.pedidos[0]!._codigo_hash).toBe(
      createHmac("sha256", "segredo-de-teste-com-32-caracteres")
        .update(`${m.pedidos[0]!._pedido}:${codigo}`)
        .digest("hex"),
    );
  });

  it("o endereço mostrado não entrega a empresa da pessoa", async () => {
    m.entrada = {
      data: { situacao: "confirma", email: "ana@clinica-sol.com.br", conta: "u9" },
      error: null,
    };
    await expect(verificar()).resolves.toMatchObject({ email: "a•••@c•••.br" });
  });

  it("leva ao banco o segredo do navegador; sem ele, vazio", async () => {
    await verificar();
    await verifyWhatsAppOtp({ data: { phone: "11977770001", code: "123456", aparelho: SEGREDO } });
    expect(m.pedidos.map((p) => p._segredo)).toEqual(["", SEGREDO]);
  });

  it("e-mail que não sai: diz, e não abre a etapa do código", async () => {
    m.emailOk = false;
    const r = await verificar();
    expect(r).toMatchObject({ ok: false });
    expect(r).not.toHaveProperty("code");
  });

  it("código do e-mail certo entra na mesma conta; errado, não", async () => {
    m.confirmada = { data: { email: "ana@exemplo.test", telefone: "5511977770001" }, error: null };
    const confirmar = () => confirmarEntradaPorEmail({ data: { pedido: PEDIDO, code: "654321" } });
    await expect(confirmar()).resolves.toMatchObject({ ok: true, access_token: "a" });
    expect(m.links).toEqual(["ana@exemplo.test"]);
    expect(m.chamadas).toEqual(["registro-do-link", PROVA, "sessao"]);
    m.confirmada = { data: null, error: null };
    await expect(confirmar()).resolves.toMatchObject({ ok: false });
    expect(m.links).toHaveLength(1);
  });

  it("“este e-mail não é meu” abre a conta vazia do número, nunca a antiga", async () => {
    const vazia = () => comecarContaVazia({ data: { pedido: PEDIDO } });
    m.vazia = { data: { situacao: "solto", telefone: "5511977770001" }, error: null };
    await expect(vazia()).resolves.toMatchObject({ ok: true });
    expect(m.createUser).toHaveBeenCalledOnce();
    expect(m.links).toEqual(["wa_5511977770001@dz23.local"]);
    for (const data of [{ situacao: "limite" }, null]) {
      m.vazia = { data, error: null };
      await expect(vazia()).resolves.toMatchObject({ ok: false });
    }
    expect(m.links).toHaveLength(1);
  });

  it("sem o contador de tentativas, nenhuma das duas segue", async () => {
    m.permitido = false;
    m.confirmada = { data: { email: "ana@exemplo.test", telefone: "5511977770001" }, error: null };
    m.vazia = { data: { situacao: "solto", telefone: "5511977770001" }, error: null };
    await expect(
      confirmarEntradaPorEmail({ data: { pedido: PEDIDO, code: "654321" } }),
    ).resolves.toMatchObject({ ok: false });
    await expect(comecarContaVazia({ data: { pedido: PEDIDO } })).resolves.toMatchObject({
      ok: false,
    });
    expect(m.links).toEqual([]);
  });
});

describe("limite de tentativas", () => {
  it("quem não consegue reservar a tentativa não chega a comparar o código", async () => {
    m.reservadas = [];
    await expect(verificar()).resolves.toEqual({ ok: false, error: "código inválido" });
    expect(m.chamadas).toEqual([]);
  });
});

describe("envio do código", () => {
  const enviar = () => sendWhatsAppOtp({ data: { phone: "11977770001" } });

  it("sai pela instância da plataforma, mesmo com uma loja que gravou esse nome", async () => {
    await expect(enviar()).resolves.toEqual({ ok: true });
    expect(m.sendText).toHaveBeenCalledWith("plataforma", "5511977770001", expect.any(String));
  });

  it.each(["dz23_3a674076695b4c1c83509692", "dz23_3a674076695b4c1c83509692_r2"])(
    "instância com nome de loja (%s): o código não sai e nada é gravado",
    async (instancia) => {
      m.instancia = instancia;
      await expect(enviar()).resolves.toEqual({ ok: false, error: "serviço de OTP indisponível" });
      expect(m.sendText).not.toHaveBeenCalled();
      expect(m.gravados).toEqual([]);
      expect(m.chamadas).toEqual([]);
    },
  );
});

// Item 1 da lista da dona: a resposta não conta se o número tem conta. Quem não provou o número só recebe o que sai da
// tabela dos códigos; perguntar por conta, ficha ou papel antes disso já seria um jeito de a resposta diferir.
describe("resposta igual com e sem conta", () => {
  it("pedir o código não consulta conta nenhuma", async () => {
    await expect(sendWhatsAppOtp({ data: { phone: "11977770001" } })).resolves.toEqual({
      ok: true,
    });
    expect(new Set(m.tabelas)).toEqual(new Set(["wa_otp_codes"]));
    expect(m.chamadas).toEqual([]);
    expect(m.createUser).not.toHaveBeenCalled();
  });

  it("código errado não consulta conta nenhuma, nem a de quem administra", async () => {
    m.papel = { data: true, error: null };
    m.codigoGuardado = "outro";
    await expect(verificar()).resolves.toEqual({ ok: false, error: "código inválido" });
    expect(new Set(m.tabelas)).toEqual(new Set(["wa_otp_codes"]));
    expect(m.chamadas).toEqual([]);
    expect(m.createUser).not.toHaveBeenCalled();
  });
});
