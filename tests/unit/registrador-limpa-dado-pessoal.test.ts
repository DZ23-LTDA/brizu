/**
 * Tudo que o registrador do servidor grava sai sem e-mail, telefone, CPF, token nem o valor citado pelo
 * banco, e continua útil: código, tabela, nome da regra, ids e horários ficam.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { limparTexto, nomeDeCampoSensivel } from "@/lib/infra/limpar-dado-pessoal";
import { reportError } from "@/lib/infra/observability.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { logError, logEvent, logWarn } from "@/lib/realtime/observability.server";

const gravados = vi.hoisted(() => [] as unknown[]);
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ insert: async (linha: unknown) => void gravados.push(linha) }) },
}));

const UUID = "3f2b9c1e-7a4d-4e8b-9c0a-1234567890ab";
const HORA = "2026-12-26T15:46:22.123Z";
const DIA = "2026-12-26 15:46:22-03";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123-def_456";
const DADOS = [
  "maria.silva@exemplo.com",
  "+55 (61) 99876-5432",
  "5561998765432",
  "99876-5432",
  "123.456.789-09",
  "12345678909",
  JWT,
  "sk_live_abcDEF123456789",
  "whsec_abcDEF123456789",
  "tokenDoConvite_abc123XYZ789def456",
];

const erroDoBanco = () =>
  Object.assign(
    new Error(
      `duplicate key value violates unique constraint "clients_shop_phone_key" (cliente maria.silva@exemplo.com)`,
      {
        cause: {
          message: `CPF 123.456.789-09 e telefone +55 (61) 99876-5432`,
          cause: new Error(`Bearer ${JWT} recusado; chave sk_live_abcDEF123456789`),
        },
      },
    ),
    {
      code: "23505",
      details: `Key (shop_id, phone)=(${UUID}, 5561998765432) already exists.`,
      hint: `veja /lembretes/sair/tokenDoConvite_abc123XYZ789def456 e whsec_abcDEF123456789, 99876-5432, 12345678909`,
    },
  );

const gravado = (espiao: { mock: { calls: unknown[][] } }) => JSON.stringify(espiao.mock.calls);
const semDado = (texto: string) => {
  for (const dado of DADOS) expect(texto).not.toContain(dado);
};

afterEach(() => vi.restoreAllMocks());

describe("o registrador não grava dado pessoal", () => {
  it.each(["error", "warn"] as const)(
    "logger.%s com o erro do banco inteiro, em qualquer campo e causa aninhada",
    (nivel) => {
      const espiao = vi.spyOn(console, nivel).mockImplementation(() => {});
      const erro = erroDoBanco();
      logger[nivel](`falha de maria.silva@exemplo.com`, erro, { bruto: erro.details });
      logger[nivel]("falha", { erro, lista: [erro.hint], code: erro.code });
      const texto = gravado(espiao);
      semDado(texto);
      for (const util of ["23505", "clients_shop_phone_key", "shop_id, phone", "already exists"])
        expect(texto).toContain(util);
    },
  );

  it("o registrador das filas também limpa", () => {
    const espioes = (["log", "info", "warn", "error"] as const).map((n) =>
      vi.spyOn(console, n).mockImplementation(() => {}),
    );
    const erro = erroDoBanco();
    logError("falhou para 5561998765432", erro, { detalhe: erro.details });
    logWarn("aviso", { detalhe: erro.hint });
    logEvent("evento", { email: "maria.silva@exemplo.com" });
    semDado(espioes.map(gravado).join());
  });

  it("resumoDoErro usa a mesma limpeza", () => {
    const resumo = resumoDoErro(erroDoBanco());
    semDado(JSON.stringify(resumo));
    expect(resumo.code).toBe("23505");
    expect(resumo.message).toContain("clients_shop_phone_key");
  });

  it("não estraga id, horário, data nem número curto", () => {
    const util = `linha ${UUID} em ${HORA} e ${DIA}, 23505, 1234567 centavos, evt_1QabcDEF, cs_test_a1B2`;
    expect(limparTexto(util)).toBe(util);
  });

  it("erro que aponta para si mesmo não derruba o registro", () => {
    const espiao = vi.spyOn(console, "error").mockImplementation(() => {});
    const erro: Error & { cause?: unknown } = new Error("volta 5561998765432");
    erro.cause = erro;
    expect(() => logger.error("x", erro)).not.toThrow();
    semDado(gravado(espiao));
  });
});

it("o erro guardado em error_logs também sai sem token nem segredo de link", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await reportError("qa", new Error(`Bearer ${JWT} recusado em /sair/tokenDoConvite_abcXYZdefGHI`));

  const texto = JSON.stringify(gravados);
  expect(texto).toContain("recusado em /sair/");
  expect(texto).not.toContain(JWT);
  expect(texto).not.toContain("tokenDoConvite");
});

it("o segredo do link do horário e o de campo com nome de segredo saem", () => {
  const escrito = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  logger.warn("link https://exemplo.invalid/horario#t=abcDEF123456xyz&state=estadoSecreto99", {
    password: "senhaSemFormato",
    apiKey: "chaveSemPrefixo",
    code: "23505",
  });

  const linha = String(escrito.mock.calls[0]);
  expect(linha).not.toMatch(/abcDEF123456xyz|estadoSecreto99|senhaSemFormato|chaveSemPrefixo/);
  expect(linha).toContain("23505");
});

it("registrar nunca lança, mesmo com getter que falha ou número grande", () => {
  const escrito = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const ruim = {
    get falha(): string {
      throw new Error("não leia");
    },
  };

  expect(() => logger.error("a", ruim)).not.toThrow();
  expect(() => logger.error("b", { total: 10n })).not.toThrow();
  expect(String(escrito.mock.calls[0])).toContain("[registro ilegível]");
});

it("dois números separados por palavra continuam legíveis", () => {
  expect(limparTexto("falha no pedido 12345 cliente 67890")).toBe(
    "falha no pedido 12345 cliente 67890",
  );
});

it("segredo em campo camelCase, rota com token e texto `senha=` também saem", () => {
  const escrito = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  logger.warn(
    "abrir /ativar/tokenDeAtivacao1 e /checkin/tokenDeChegada2 ?Token=tokenMaiusculo3 password=senhaSolta4",
    {
      clientSecret: "segredoCamel5",
      accessToken: "segredoCamel6",
      refreshToken: "segredoCamel7",
      serviceRoleKey: "segredoCamel8",
      total_tokens: 1200,
    },
  );

  const linha = String(escrito.mock.calls[0]);
  expect(linha).not.toMatch(
    /tokenDeAtivacao1|tokenDeChegada2|tokenMaiusculo3|senhaSolta4|segredoCamel/,
  );
  expect(linha).toContain("1200");
});

it("telefone com DDD separado por hífen e CNPJ solto também saem", () => {
  expect(limparTexto("telefone 61-3333-4444 e 61-99999-8888")).toBe("telefone [número] e [número]");
  expect(limparTexto("cliente 12.345.678/0001-95")).toBe("cliente [número]");
});

it("em produção a pilha não sai, nem a da causa, e erro com getter que falha não lança", () => {
  const escrito = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const alvo = logger as unknown as { isProd: boolean };
  const antes = alvo.isProd;
  alvo.isProd = true;
  try {
    logger.error("a", new Error("fora", { cause: new Error("dentro") }));
    const ruim = new Error("b");
    Object.defineProperty(ruim, "cause", {
      get: () => {
        throw new Error("não leia");
      },
    });
    expect(() => logger.error("b", ruim)).not.toThrow();
  } finally {
    alvo.isProd = antes;
  }
  expect(String(escrito.mock.calls[0])).toContain("dentro");
  expect(String(escrito.mock.calls[0])).not.toContain("stack");
});

it("toJSON do próprio objeto não devolve o dado cru nem derruba o registro", () => {
  const escrito = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  logger.warn("a", { toJSON: () => ({ quem: "pessoa@exemplo.invalid" }) });
  expect(() =>
    logger.warn("b", {
      toJSON: () => {
        throw new Error("não");
      },
    }),
  ).not.toThrow();
  expect(String(escrito.mock.calls[0])).not.toContain("pessoa@exemplo.invalid");
});

it("nome e telefone saem pelo nome do campo, chave com dado pessoal é limpa e data não derruba", () => {
  const escrito = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  logger.warn("a", {
    nome: "Pessoa Exemplo",
    telefone: "3333-4444",
    birthday: "1990-05-12",
    "pessoa@exemplo.invalid": 1,
  });
  const data = new Date();
  data.toJSON = () => {
    throw new Error("não");
  };

  expect(() => logger.warn("b", { quando: data })).not.toThrow();
  expect(String(escrito.mock.calls[0])).not.toMatch(
    /Pessoa Exemplo|3333-4444|1990-05-12|pessoa@exemplo/,
  );
});

it("registrador das filas em produção mantém nome e causa sem pilha; variações de nome de campo saem", () => {
  const escrito = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubEnv("PROD", true);
  try {
    logError("fila", new TypeError("fora", { cause: new Error("dentro") }), {
      fullName: "Pessoa Um",
      first_name: "Pessoa Dois",
      lastName: "Pessoa Tres",
      birth_date: "1990-05-12",
    });
  } finally {
    vi.unstubAllEnvs();
  }

  const linha = String(escrito.mock.calls[0]);
  expect(linha).toContain("TypeError");
  expect(linha).toContain("dentro");
  expect(linha).not.toMatch(/stack|Pessoa |1990-05-12/);
});

it("texto longo sem e-mail não trava o registro, e chave `sk-` de provedor de IA sai", () => {
  const inicio = performance.now();
  limparTexto("1".repeat(100_000));
  expect(performance.now() - inicio).toBeLessThan(2000);

  expect(limparTexto("chave sk-proj-AbCd1234_EfGh5678-IjKl recusada")).toBe(
    "chave [token] recusada",
  );
});

it("nome composto do cliente e token com `+`, `/` e `=` saem inteiros", () => {
  const escrito = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  logger.warn("volta em /x?access_token=AbCdEfGhIj+/KlMn== fim", {
    customerName: "Pessoa Um",
    client_name: "Pessoa Dois",
    userName: "Pessoa Tres",
    displayName: "Pessoa Quatro",
  });

  const linha = String(escrito.mock.calls[0]);
  expect(linha).toContain("access_token=[token] fim");
  expect(linha).not.toContain("Pessoa ");
});

it("o endereço do WhatsApp não leva o telefone nem o identificador da pessoa", () => {
  const limpo = limparTexto("envio a 5561999998888@s.whatsapp.net e 123456789012345@lid falhou");

  expect(limpo).not.toMatch(/999998888|123456789012345/);
  expect(limpo).toContain("falhou");
});

it("100 mil caracteres de dígitos, espaços e parênteses não travam a limpeza", () => {
  const textos = ["1 (".repeat(34_000), "1" + "(".repeat(100_000), "9 ".repeat(50_000)];

  for (const texto of textos) {
    const inicio = performance.now();
    limparTexto(texto);
    expect(performance.now() - inicio).toBeLessThan(2000);
  }
});

it("o contexto guardado em error_logs oculta os mesmos nomes de campo que o registrador", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await reportError("qa-contexto", new Error("falhou"), {
    extra: { customerName: "Pessoa Exemplo", phone_number: 5511999999999, credential: "opaca-123" },
  });

  const texto = JSON.stringify(gravados.at(-1));
  expect(texto).toContain("qa-contexto");
  expect(texto).not.toMatch(/Pessoa Exemplo|5511999999999|opaca-123/);
});

it("reportError não lança com contexto cíclico, e variações de nome e e-mail composto saem", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const ciclo: Record<string, unknown> = {};
  ciclo.eu = ciclo;
  await expect(reportError("qa-ciclo", new Error("x"), { extra: ciclo })).resolves.toBeUndefined();
  expect(JSON.stringify(gravados.at(-1))).toContain("qa-ciclo");
  expect(JSON.stringify(gravados.at(-1))).toContain("não montado");

  await reportError("qa-nomes", new Error("x"), {
    extra: {
      credentials: "v1-opaca",
      mobile_phone: 5511999999999,
      cellphone: 5511999999999,
      card_number: 4111111111111111,
      passwd: "v2-opaca",
      billing_email: "pessoa@exemplo.invalid",
    },
  });
  expect(JSON.stringify(gravados.at(-1))).toContain("qa-nomes");
  expect(JSON.stringify(gravados.at(-1))).not.toMatch(
    /opaca|5511999999999|4111111111111111|pessoa@/,
  );
});

it("o campo sensível é reconhecido também com prefixo ou sufixo, sem esconder campo técnico", () => {
  for (const nome of [
    "given_name",
    "surname",
    "customer_phone",
    "clientPhone",
    "billing_email",
    "email_address",
    "address",
    "nome",
    "billing_address",
    "homeAddress",
    "endereco_entrega",
    "address_number",
    "logradouro_numero",
    "address_line_1",
    "addressLine2",
    "street_address",
    "user_cpf",
    "cpf_titular",
    "client_whatsapp",
    "recipientPhoneNumber",
  ])
    expect(nomeDeCampoSensivel(nome), nome).toBe(true);
  for (const nome of [
    "userId",
    "ip_address",
    "client_ip_address",
    "mac_address",
    "remote_address",
    "email_sent",
    "template_name",
    "whatsapp_message_id",
    "phone_number_id",
    "errorName",
  ])
    expect(nomeDeCampoSensivel(nome), nome).toBe(false);
});

it("campo composto terminado em nome sai oculto, salvo nome técnico", () => {
  for (const nome of [
    "contact_name",
    "recipientName",
    "patient_name",
    "guest_name",
    "nome_do_cliente",
    "nomeCliente",
    "fooBarName",
    "cpf_do_titular",
  ])
    expect(nomeDeCampoSensivel(nome), nome).toBe(true);
  for (const nome of [
    "instanceName",
    "channelName",
    "hostname",
    "name",
    "step_name",
    "nomeDaEtapa",
    "tool_name",
    "function_name",
    "file_name",
    "table_name",
    "constraint_name",
    "job_name",
    "queue_name",
    "event_name",
  ])
    expect(nomeDeCampoSensivel(nome), nome).toBe(false);
});

it("logger.info e logger.warn não lançam com contexto cíclico nem com getter que falha", async () => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { logger } = await import("@/lib/infra/observability.server");
  const ciclo: Record<string, unknown> = {};
  ciclo.eu = ciclo;
  const falha = {
    get x(): string {
      throw new Error("getter");
    },
  };
  for (const contexto of [ciclo, falha]) {
    expect(() => logger.info("qa", "m", contexto)).not.toThrow();
    expect(() => logger.warn("qa", "m", contexto)).not.toThrow();
  }
});
