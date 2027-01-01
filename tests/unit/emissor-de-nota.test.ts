import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R66, fatia 2: a chave do emissor de nota. Emissor falso (fetch trocado), cofre de verdade com chave mestra de teste.
 * O que cada papel pode é do banco (tests/sql/emissor-de-nota.sql); aqui, o que o servidor faz com a resposta dele.
 */
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  /** o que o banco responde a brizu_confirmacao_recente */
  confirmacao: { data: true, error: null } as { data: unknown; error: { code: string } | null },
  perguntas: [] as string[],
  limite: true,
  sessao: { data: "viva", error: null } as { data: string | null; error: { code: string } | null },
  email: vi.fn(),
  registro: [] as unknown[],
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
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string, args: unknown) =>
      nome === "get_vault_secret"
        ? Promise.resolve({ data: "chave-mestra-de-teste", error: null })
        : m.rpc(nome, args),
    from: (tabela: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data:
              tabela === "shops"
                ? { name: "Estúdio Um", owner_id: "dona" }
                : { full_name: "Bia Admin" },
          }),
        }),
      }),
    }),
    auth: {
      admin: { getUserById: async () => ({ data: { user: { email: "dona@teste.invalid" } } }) },
    },
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: m.limite, count: 1, retryAfter: 0 }),
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: m.email }));
vi.mock("@/lib/infra/logger", () => {
  const anota = (...a: unknown[]) => void m.registro.push(a);
  return { logger: { info: anota, warn: anota, error: anota, debug: anota } };
});

const f = await import("@/lib/fiscal/emissor.functions");
const { abrirChave, fecharChave } = await import("@/lib/fiscal/cofre-do-emissor.server");
const { conferirChaveNoMotor, enderecoDoMotor } = await import("@/lib/fiscal/motor-brizu.server");
const { codigoDeServico, mostrarCodigo } = await import("@/lib/fiscal/emissor");
const { encryptSecret } = await import("@/lib/infra/secrets.server");

const LOJA = "11111111-1111-4111-8111-111111111111";
const CONTA = "66666666-6666-4666-8666-666666666666";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const VERSAO = "33333333-3333-4333-8333-333333333333";
const SERVICO = "44444444-4444-4444-8444-444444444444";
const CHAVE = "onb_teste_ABCDEFGHIJKLMNOP_7890";
const CNPJ = "11222333000181";
const MOTOR = "https://motor.teste.invalid";
const DO_BRIZU = { emissor: "motor_brizu", ambiente: "homologacao" };
const CADASTRO = {
  ambiente: "homologacao",
  cnpj_prestador: "11.222.333/0001-81",
  codigo_tributacao_nacional: "06.01.01",
};
/** a sessão da pessoa só serve para o banco dizer de quem ela é (20261124003453) */
const daPessoa = {
  rpc: async (nome: string) => {
    m.perguntas.push(nome);
    if (nome === "brizu_estado_da_sessao") return m.sessao;
    if (nome === "brizu_confirmacao_recente") return m.confirmacao;
    return { data: null, error: { code: "PGRST202" } };
  },
};
const SUPORTE = { data: "suporte", error: null };
const NAO_CONFIRMOU = { data: false, error: null };
const SEM_RESPOSTA = { data: null, error: { code: "PGRST202" } };

const chamar = <T>(fn: T, data: unknown) =>
  (fn as unknown as (a: unknown) => Promise<Record<string, unknown>>)({
    data,
    context: { userId: "admin", supabase: daPessoa },
  });
const gravar = () => chamar(f.gravarChaveDoEmissor, { shopId: LOJA, chave: CHAVE, versao: null });
const testar = () => chamar(f.testarChaveDoEmissor, { shopId: LOJA });
const remover = () => chamar(f.removerChaveDoEmissor, { shopId: LOJA, versao: VERSAO });

const pedidos: Array<{ url: string; init: RequestInit }> = [];
/** o motor falso: a resposta de cada caminho */
function motor(respostas: Record<string, { status?: number; corpo?: unknown } | Error>) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    pedidos.push({ url, init });
    const r = respostas[new URL(url).pathname];
    if (!r) throw new Error(`caminho inesperado ${url}`);
    if (r instanceof Error) throw r;
    return new Response(typeof r.corpo === "string" ? r.corpo : JSON.stringify(r.corpo ?? {}), {
      status: r.status ?? 200,
    });
  });
}
const motorCerto = (cadastros: unknown = [CADASTRO]) =>
  motor({
    "/v1/me": { corpo: { id: CONTA, status: "active" } },
    "/v1/me/config-fiscal": { corpo: cadastros },
  });

beforeEach(() => {
  m.confirmacao = { data: true, error: null };
  m.perguntas = [];
  m.limite = true;
  m.sessao = { data: "viva", error: null };
  m.registro = [];
  pedidos.length = 0;
  m.email.mockReset().mockResolvedValue({ ok: true });
  m.rpc.mockReset().mockResolvedValue({ data: "ok", error: null });
  vi.stubEnv("MOTOR_FISCAL_URL", MOTOR);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("cofre: a chave só abre no endereço dela", () => {
  it("abre no próprio estabelecimento e não abre copiada para outro, outro emissor ou outro ambiente", async () => {
    const envelope = await fecharChave({ loja: LOJA, ...DO_BRIZU }, CHAVE);
    expect(envelope).not.toContain(CHAVE);
    expect(await abrirChave({ loja: LOJA, ...DO_BRIZU }, envelope)).toBe(CHAVE);
    expect(await abrirChave({ loja: OUTRA, ...DO_BRIZU }, envelope)).toBeNull();
    expect(await abrirChave({ loja: LOJA, ...DO_BRIZU, emissor: "contora" }, envelope)).toBeNull();
    expect(
      await abrirChave({ loja: LOJA, ...DO_BRIZU, ambiente: "producao" }, envelope),
    ).toBeNull();
  });

  it("segredo de outra parte do sistema e envelope mexido não abrem", async () => {
    const e = { loja: LOJA, ...DO_BRIZU };
    expect(await abrirChave(e, await encryptSecret("token-do-whatsapp"))).toBeNull();
    expect(await abrirChave(e, await encryptSecret('"texto"'))).toBeNull();
    const envelope = await fecharChave(e, CHAVE);
    expect(await abrirChave(e, `${envelope.slice(0, -6)}AAAA==`)).toBeNull();
  });
});

describe("conferir a chave no motor", () => {
  const conferir = () => conferirChaveNoMotor(MOTOR, CHAVE, CNPJ);

  it("chave deste CNPJ, no ambiente de testes e com código: certa", async () => {
    motorCerto();
    expect(await conferir()).toEqual({
      ok: true,
      cnpj: CNPJ,
      codigo: "060101",
      conta: CONTA,
    });
    for (const p of pedidos) {
      expect(p.init.redirect).toBe("error");
      expect(p.init.signal).toBeInstanceOf(AbortSignal);
      expect(p.init.method ?? "GET").toBe("GET");
      expect(p.url).not.toContain(CHAVE);
    }
  });

  it.each([
    [
      "CNPJ de outra empresa",
      [{ ...CADASTRO, cnpj_prestador: "11444777000161" }],
      "cnpj_diferente",
    ],
    ["sem CNPJ", [{ ...CADASTRO, cnpj_prestador: null }], "falta_cnpj_no_emissor"],
    ["de produção", [{ ...CADASTRO, ambiente: "producao" }], "chave_de_producao"],
    ["com produção junto", [CADASTRO, { ...CADASTRO, ambiente: "producao" }], "chave_de_producao"],
    ["ambiente que não conhecemos", [{ ...CADASTRO, ambiente: "novo" }], "chave_de_producao"],
    ["dois cadastros", [CADASTRO, CADASTRO], "varios_cadastros"],
    ["sem cadastro", [], "falta_cadastro"],
    ["sem código", [{ ...CADASTRO, codigo_tributacao_nacional: null }], "falta_codigo"],
    ["resposta de outro formato", { itens: [CADASTRO] }, "emissor_fora"],
  ])("%s: não serve", async (_nome, cadastros, motivo) => {
    motorCerto(cadastros);
    expect(await conferir()).toEqual({ ok: false, motivo });
  });

  describe("em produção (FISCAL_AMBIENTE=producao)", () => {
    const PROD = { ...CADASTRO, ambiente: "producao" };
    beforeEach(() => vi.stubEnv("FISCAL_AMBIENTE", "producao"));

    it("cadastro de produção válido: aceita", async () => {
      motorCerto([PROD]);
      expect(await conferir()).toEqual({ ok: true, cnpj: CNPJ, codigo: "060101", conta: CONTA });
    });

    it.each([
      ["de homologação", [CADASTRO], "chave_de_homologacao"],
      ["com homologação junto", [PROD, CADASTRO], "chave_de_homologacao"],
      ["ambiente que não conhecemos", [{ ...PROD, ambiente: "novo" }], "chave_de_homologacao"],
      ["sem cadastro", [], "falta_cadastro"],
      ["CNPJ de outra empresa", [{ ...PROD, cnpj_prestador: "11444777000161" }], "cnpj_diferente"],
      ["sem código", [{ ...PROD, codigo_tributacao_nacional: null }], "falta_codigo"],
    ])("%s: recusa com o motivo certo", async (_nome, cadastros, motivo) => {
      motorCerto(cadastros);
      expect(await conferir()).toEqual({ ok: false, motivo });
    });

    it("só o valor exato liga produção: 'PRODUCAO' maiúsculo continua em homologação", async () => {
      vi.stubEnv("FISCAL_AMBIENTE", "PRODUCAO");
      motorCerto([PROD]);
      expect(await conferir()).toEqual({ ok: false, motivo: "chave_de_producao" });
    });
  });

  it.each([
    [401, "chave_recusada"],
    [403, "conta_parada"],
    [429, "emissor_fora"],
    [500, "emissor_fora"],
  ])("HTTP %i vira %s", async (status, motivo) => {
    motor({ "/v1/me": { status } });
    expect(await conferir()).toEqual({ ok: false, motivo });
  });

  it("conta suspensa, corpo ilegível, corpo enorme e queda de rede", async () => {
    motor({ "/v1/me": { corpo: { status: "suspended" } } });
    expect(await conferir()).toEqual({ ok: false, motivo: "conta_parada" });
    // sem saber de quem é a chave, não aprova
    motor({ "/v1/me": { corpo: { status: "active" } } });
    expect(await conferir()).toEqual({ ok: false, motivo: "emissor_fora" });
    motor({ "/v1/me": { corpo: "<html>" } });
    expect(await conferir()).toEqual({ ok: false, motivo: "emissor_fora" });
    motor({ "/v1/me": { corpo: { status: "active", lixo: "x".repeat(300_000) } } });
    expect(await conferir()).toEqual({ ok: false, motivo: "emissor_fora" });
    motor({ "/v1/me": new TypeError(`invalid header value ${CHAVE}`) });
    expect(await conferir()).toEqual({ ok: false, motivo: "emissor_fora" });
  });

  it("o endereço vem do ambiente, com https (http só na própria máquina)", () => {
    expect(enderecoDoMotor()).toBe(MOTOR);
    vi.stubEnv("MOTOR_FISCAL_URL", "http://motor.interno");
    expect(enderecoDoMotor()).toBeNull();
    vi.stubEnv("MOTOR_FISCAL_URL", "http://127.0.0.1:8000");
    expect(enderecoDoMotor()).toBe("http://127.0.0.1:8000");
    vi.stubEnv("MOTOR_FISCAL_URL", "");
    expect(enderecoDoMotor()).toBeNull();
  });
});

describe("quem não passa não chega ao banco nem ao emissor", () => {
  const acoes = [
    ["gravar", gravar],
    ["testar", testar],
    ["remover", remover],
  ] as const;

  it.each(acoes)(
    "%s: o suporte na conta da dona, ou a sessão que o banco não confirma",
    async (_n, agir) => {
      motorCerto();
      for (const [sessao, porque] of [
        [SUPORTE, "suporte"],
        [{ data: "encerrada", error: null }, "entrar_de_novo"],
        [{ data: null, error: null }, "entrar_de_novo"],
        [{ data: null, error: { code: "PGRST202" } }, "indisponivel"],
      ] as const) {
        m.sessao = sessao;
        expect(await agir()).toEqual({ ok: false, porque });
      }
      expect(m.rpc).not.toHaveBeenCalled();
      expect(pedidos).toEqual([]);
    },
  );

  it.each(acoes)(
    "%s: sem a confirmação extra, recusa em vez de deixar passar",
    async (_n, agir) => {
      motorCerto();
      for (const [confirmacao, porque] of [
        // nunca confirmou, ou entrou há mais de 15 minutos: o banco responde o mesmo "não"
        [{ data: false, error: null }, "entrar_de_novo"],
        [{ data: null, error: null }, "entrar_de_novo"],
        // só o "sim" de verdade vale
        [{ data: "true", error: null }, "entrar_de_novo"],
        [{ data: null, error: { code: "PGRST202" } }, "indisponivel"],
        [{ data: true, error: { code: "57014" } }, "indisponivel"],
      ] as const) {
        m.confirmacao = confirmacao;
        expect(await agir()).toEqual({ ok: false, porque });
      }
      expect(m.rpc).not.toHaveBeenCalled();
      expect(pedidos).toEqual([]);
    },
  );

  it.each(acoes)("%s: limite por hora", async (_n, agir) => {
    m.limite = false;
    expect(await agir()).toEqual({ ok: false, porque: "muitas_tentativas" });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it.each(acoes)("%s: o suporte não passa nem com a entrada de agora", async (_n, agir) => {
    m.sessao = SUPORTE;
    m.confirmacao = { data: true, error: null };
    expect(await agir()).toEqual({ ok: false, porque: "suporte" });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("abrir a tela não pede a confirmação: ela é de cada ação", async () => {
    m.confirmacao = NAO_CONFIRMOU;
    m.rpc.mockResolvedValue({
      data: { pode_remover: true, tem_cnpj: true, emissor: null, historico: [], servicos: [] },
      error: null,
    });
    expect(await chamar(f.verEmissorDeNota, { shopId: LOJA })).toMatchObject({
      ok: true,
      emissor: { aberto: true },
    });
    expect(m.perguntas).toEqual(["brizu_estado_da_sessao"]);
  });

  it("motor desligado: não guarda chave", async () => {
    vi.stubEnv("MOTOR_FISCAL_URL", "");
    expect(await gravar()).toEqual({ ok: false, porque: "indisponivel" });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("gravar e remover", () => {
  it("cifra, manda só o final em claro e avisa a dona, sem a chave em lugar nenhum", async () => {
    const r = await gravar();
    expect(r).toEqual({ ok: true, avisou: true });
    const [nome, args] = m.rpc.mock.calls[0] as [string, Record<string, string>];
    expect(nome).toBe("brizu_emissor_gravar");
    expect(args).toMatchObject({ _shop_id: LOJA, _quem: "admin", _final: "7890", _versao: null });
    expect(await abrirChave({ loja: LOJA, ...DO_BRIZU }, args._chave_cifrada!)).toBe(CHAVE);
    const mensagem = m.email.mock.calls[0]![0] as { to: string; text: string };
    expect(mensagem.to).toBe("dona@teste.invalid");
    expect(mensagem.text).toContain("por Bia Admin");
    expect(JSON.stringify([m.rpc.mock.calls, m.email.mock.calls, m.registro, r])).not.toContain(
      CHAVE,
    );
  });

  it("o e-mail que falha não desfaz a mudança, e a resposta diz", async () => {
    m.email.mockRejectedValue(new Error("fora"));
    expect(await gravar()).toEqual({ ok: true, avisou: false });
  });

  it.each(["mudou", "sem_permissao"])("o banco disse %s: não avisa ninguém", async (resposta) => {
    m.rpc.mockResolvedValue({ data: resposta, error: null });
    expect(await gravar()).toEqual({ ok: false, porque: resposta });
    expect(await remover()).toEqual({ ok: false, porque: resposta });
    expect(m.email).not.toHaveBeenCalled();
  });

  it("erro do banco: frase nossa, sem a chave no erro nem no registro", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: `linha ${CHAVE}` } });
    const erro = await gravar().catch((e: Error) => e);
    expect(String(erro)).toContain("Não foi possível concluir");
    expect(`${String(erro)}${JSON.stringify(m.registro)}`).not.toContain(CHAVE);
  });

  it("chave com quebra de linha, acento ou curta demais nem entra", async () => {
    for (const chave of ["x".repeat(20) + "\r\nX-Outro: 1", "é".repeat(20), "curta"])
      await expect(
        chamar(f.gravarChaveDoEmissor, { shopId: LOJA, chave, versao: null }),
      ).rejects.toThrow();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("testar", () => {
  const guardada = async (loja = LOJA, cnpj: string | null = CNPJ) => ({
    ...DO_BRIZU,
    chave_cifrada: await fecharChave({ loja, ...DO_BRIZU }, CHAVE),
    versao: VERSAO,
    cnpj,
  });
  const banco = (linha: unknown, valeu = true) =>
    m.rpc.mockImplementation(async (nome: string) => ({
      data: nome === "brizu_emissor_para_testar" ? (linha ? [linha] : []) : valeu,
      error: null,
    }));
  const gravados = () => m.rpc.mock.calls.filter(([n]) => n === "brizu_emissor_testado");

  it("chave certa: grava o CNPJ e o código que o emissor devolveu", async () => {
    motorCerto();
    banco(await guardada());
    expect(await testar()).toEqual({ ok: true, motivo: null });
    expect(gravados()[0]![1]).toEqual({
      _shop_id: LOJA,
      _quem: "admin",
      _versao: VERSAO,
      _motivo: null,
      _cnpj: CNPJ,
      _codigo: "060101",
      _conta: CONTA,
    });
  });

  it("CNPJ diferente: fica gravado como problema", async () => {
    motorCerto([{ ...CADASTRO, cnpj_prestador: "11444777000161" }]);
    banco(await guardada());
    expect(await testar()).toEqual({ ok: true, motivo: "cnpj_diferente" });
    expect(gravados()[0]![1]).toMatchObject({ _motivo: "cnpj_diferente", _cnpj: null });
  });

  it("emissor fora do ar: não estraga o último resultado", async () => {
    motor({ "/v1/me": new Error("rede") });
    banco(await guardada());
    expect(await testar()).toEqual({ ok: true, motivo: "emissor_fora" });
    expect(gravados()).toEqual([]);
  });

  it("envelope copiado de outro estabelecimento não abre, e a chave alheia não sai daqui", async () => {
    motorCerto();
    banco(await guardada(OUTRA));
    expect(await testar()).toEqual({ ok: true, motivo: "chave_ilegivel" });
    expect(pedidos).toEqual([]);
  });

  it("sem linha (sem permissão), sem CNPJ, e chave trocada durante o teste", async () => {
    motorCerto();
    banco(null);
    expect(await testar()).toEqual({ ok: false, porque: "sem_permissao" });
    banco(await guardada(LOJA, null));
    expect(await testar()).toEqual({ ok: true, motivo: "falta_cnpj" });
    expect(pedidos).toEqual([]);
    banco(await guardada(), false);
    expect(await testar()).toEqual({ ok: false, porque: "mudou" });
  });
});

describe("ver e serviços", () => {
  const LIDO = {
    pode_remover: false,
    tem_cnpj: true,
    emissor: {
      final: "7890",
      versao: VERSAO,
      testada_em: "2026-12-26T10:00:00Z",
      motivo: null,
      codigo: "060101",
      cnpj_mudou: false,
    },
    historico: [],
    servicos: [],
  };

  it("fechado só sem o motor; a situação acompanha o banco", async () => {
    const ver = async (emissor: unknown = LIDO.emissor) => {
      m.rpc.mockResolvedValue({ data: { ...LIDO, emissor }, error: null });
      const r = await chamar(f.verEmissorDeNota, { shopId: LOJA });
      return r.emissor as { aberto: boolean; chave: { situacao: string } | null };
    };
    expect((await ver()).aberto).toBe(true);
    expect((await ver()).chave?.situacao).toBe("certa");
    expect((await ver({ ...LIDO.emissor, cnpj_mudou: true })).chave?.situacao).toBe("cnpj_mudou");
    expect((await ver({ ...LIDO.emissor, motivo: "falta_codigo" })).chave?.situacao).toBe(
      "com_problema",
    );
    expect((await ver({ ...LIDO.emissor, testada_em: null })).chave?.situacao).toBe("sem_teste");
    expect((await ver(null)).chave).toBeNull();
    vi.stubEnv("MOTOR_FISCAL_URL", "");
    expect((await ver()).aberto).toBe(false);
  });

  it("quem não configura recebe só a recusa", async () => {
    m.rpc.mockResolvedValue({ data: null, error: null });
    expect(await chamar(f.verEmissorDeNota, { shopId: LOJA })).toEqual({
      ok: false,
      porque: "sem_permissao",
    });
  });

  it("o suporte nem lê: o final da chave e o histórico não saem do banco", async () => {
    m.rpc.mockResolvedValue({ data: LIDO, error: null });
    m.sessao = SUPORTE;
    expect(await chamar(f.verEmissorDeNota, { shopId: LOJA })).toEqual({
      ok: false,
      porque: "suporte",
    });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("serviço: grava sem a confirmação extra, mas nunca pelo suporte", async () => {
    m.confirmacao = NAO_CONFIRMOU;
    const dados = { shopId: LOJA, servicoId: SERVICO, texto: "Beleza", codigo: "060101" };
    m.sessao = SUPORTE;
    expect(await chamar(f.gravarServicoNaNota, dados)).toEqual({ ok: false, porque: "suporte" });
    expect(m.rpc).not.toHaveBeenCalled();
    m.sessao = { data: "viva", error: null };
    expect(await chamar(f.gravarServicoNaNota, dados)).toEqual({ ok: true });
    m.rpc.mockResolvedValue({ data: "nao_encontrado", error: null });
    expect(await chamar(f.gravarServicoNaNota, dados)).toEqual({
      ok: false,
      porque: "nao_encontrado",
    });
    await expect(chamar(f.gravarServicoNaNota, { ...dados, codigo: "06" })).rejects.toThrow();
  });

  it("código do serviço: aceita com e sem ponto, recusa o resto", () => {
    expect(codigoDeServico(" 06.01.01 ")).toBe("060101");
    expect(codigoDeServico("060101")).toBe("060101");
    expect(codigoDeServico("0601")).toBeNull();
    expect(codigoDeServico("06.01.0A")).toBeNull();
    expect(mostrarCodigo("060101")).toBe("06.01.01");
  });
});

describe("cancelar a nota: o que barra antes do banco", () => {
  const PEDIDO = { razao: "erro", explicacao: "  O valor saiu errado na nota " };
  const cancelar = async (pedido: unknown = PEDIDO) => {
    const { cancelarNota } = await import("@/lib/fiscal/nota.functions");
    return chamar(cancelarNota, { shopId: LOJA, notaId: SERVICO, pedido });
  };

  it("vai ao banco com a conta de quem pediu, e a recusa do banco vira frase conhecida", async () => {
    expect(await cancelar()).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith("brizu_cancelamento_pedir", {
      _shop_id: LOJA,
      _nota_id: SERVICO,
      _quem: "admin",
      _razao: "erro",
      _explicacao: "O valor saiu errado na nota",
    });
    m.rpc.mockResolvedValue({ data: "nao_encontrada", error: null });
    expect(await cancelar(null)).toEqual({ ok: false, porque: "nao_encontrada" });
    m.rpc.mockResolvedValue({ data: "algo_novo", error: null });
    expect(await cancelar()).toEqual({ ok: false, porque: "nao_encontrada" });
  });

  it.each<[string, () => void, string]>([
    ["suporte", () => void (m.sessao = SUPORTE), "suporte"],
    [
      "sessão não conferida",
      () => void (m.sessao = { data: null, error: { code: "x" } }),
      "indisponivel",
    ],
    ["sem a confirmação extra", () => void (m.confirmacao = NAO_CONFIRMOU), "entrar_de_novo"],
    ["confirmação sem resposta", () => void (m.confirmacao = SEM_RESPOSTA), "indisponivel"],
    ["limite", () => void (m.limite = false), "muitas_tentativas"],
    ["motor desligado", () => void vi.stubEnv("MOTOR_FISCAL_URL", ""), "indisponivel"],
  ])("%s: nada chega ao banco", async (_, preparar, porque) => {
    preparar();
    expect(await cancelar()).toEqual({ ok: false, porque });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it.each([
    "Emitida para o CPF 529.982.247-25 por engano",
    "Emitida para 529 982 247 25 por engano",
    "Era para a empresa 11.222.333/0001-81",
    "Era para a empresa 11 222 333 0001 81",
    "Falar com ela no (11) 98765-4321 amanhã",
    "Falar com ela no 98765-4321 amanhã",
  ])("explicação com documento ou telefone é recusada antes do banco: %s", async (explicacao) => {
    expect(await cancelar({ ...PEDIDO, explicacao })).toEqual({
      ok: false,
      porque: "explicacao_com_dado",
    });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("número da nota, data, hora e valor não são confundidos com documento", async () => {
    const explicacao =
      "A nota 1234 de 10/11/2026 às 14:30 saiu com R$ 1.250,00 em vez de R$ 125,00";
    expect(await cancelar({ ...PEDIDO, explicacao })).toEqual({ ok: true });
  });

  it("motivo inventado ou explicação curta não passa", async () => {
    await expect(cancelar({ ...PEDIDO, razao: "x" })).rejects.toThrow();
    await expect(cancelar({ ...PEDIDO, explicacao: "  curta demais  " })).rejects.toThrow();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("as respostas sobre nota fiscal", () => {
  const DADOS = { shopId: LOJA, situacao: null, parceiro: false };

  it("grava sem a confirmação extra, com a conta de quem respondeu; o suporte não vê nem responde", async () => {
    m.confirmacao = NAO_CONFIRMOU;
    m.rpc.mockResolvedValue({ data: true, error: null });
    expect(await chamar(f.responderSobreNota, DADOS)).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith("brizu_nota_resposta_gravar", {
      _shop_id: LOJA,
      _quem: "admin",
      _situacao: null,
      _parceiro: false,
    });
    m.rpc.mockClear();
    m.sessao = SUPORTE;
    expect(await chamar(f.responderSobreNota, DADOS)).toEqual({ ok: false, porque: "suporte" });
    expect(await chamar(f.verRespostaSobreNota, { shopId: LOJA })).toEqual({
      ok: false,
      porque: "suporte",
    });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("quem o banco não aceita lê que não tem permissão, e resposta inventada não passa", async () => {
    m.rpc.mockResolvedValue({ data: false, error: null });
    expect(await chamar(f.responderSobreNota, DADOS)).toEqual({
      ok: false,
      porque: "sem_permissao",
    });
    m.rpc.mockResolvedValue({ data: null, error: null });
    expect(await chamar(f.verRespostaSobreNota, { shopId: LOJA })).toEqual({
      ok: false,
      porque: "sem_permissao",
    });
    await expect(chamar(f.responderSobreNota, { ...DADOS, situacao: "x" })).rejects.toThrow();
    await expect(chamar(f.responderSobreNota, { ...DADOS, parceiro: null })).rejects.toThrow();
  });
});
