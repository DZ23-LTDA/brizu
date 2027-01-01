import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Send SMS Hook do Supabase Auth (F23 passo 2, fatia 2; R105 a R108, R110):
 * assinatura Standard Webhooks pelo auxiliar único, falha fechada sem segredo
 * ou sem chave, só número do Brasil, entrega com três estados (só repete sem
 * enviar depois de SUCESSO), limites e teto de custo antes do provedor,
 * orçamento de tempo, envio pela SMS Dev com dublê (nenhum SMS real sai em
 * teste) e nada sensível no log.
 *
 * O Auth (v2.197) só mostra a mensagem do hook quando a resposta é 200 com
 * {"error":{"http_code","message"}}: os erros para a tela saem assim.
 */
const registro = vi.hoisted(() => ({ linhas: [] as string[] }));
vi.mock("@/lib/infra/logger", () => {
  const guardar =
    () =>
    (...args: unknown[]) => {
      registro.linhas.push(JSON.stringify(args));
    };
  return { logger: { info: guardar(), warn: guardar(), error: guardar(), debug: guardar() } };
});
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => {
    throw new Error("o teste injeta o limitador; o real não pode ser chamado");
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy(
    {},
    {
      get() {
        throw new Error("o teste injeta as entregas; o banco real não pode ser chamado");
      },
    },
  ),
}));

const { conferirAssinaturaStandardWebhooks, JANELA_STANDARD_WEBHOOKS_S } =
  await import("@/lib/seguranca/assinatura.server");
const hook = await import("@/lib/sms/hook-sms.server");
const {
  textoDoSms,
  MENSAGEM_SMS_INDISPONIVEL,
  MENSAGEM_SMS_FORA_DO_BRASIL,
  LIMITES_SMS,
  MINIMO_PARA_ENVIAR_MS,
} = hook;
const { ORCAMENTO_MS } = await import("@/lib/infra/hook-do-auth.server");
const { MENSAGEM_SMS_JA_PEDIDO, MENSAGEM_SMS_TENTE_DE_NOVO, mensagemDeEspera } =
  await import("@/lib/sms/mensagens");
const { URL_SMSDEV, PRAZO_SMSDEV_MS } = await import("@/lib/sms/smsdev.server");

// segredo de teste no formato do painel do Supabase (32 bytes em base64)
const CHAVE = Buffer.alloc(32, 7);
const SEGREDO = `v1,whsec_${CHAVE.toString("base64")}`;
const OUTRA = `v1,whsec_${Buffer.alloc(32, 9).toString("base64")}`;
const CHAVE_SMSDEV = "chave-smsdev-de-teste-NUNCA-NO-LOG";
const AGORA = 1_800_000_000_000;
const USER_ID = "6481a5c1-3d37-4a56-9f6a-bee08c554965";
const OTP = "561166";
const DESTINO = "5561987654321";
const IP = "203.0.113.77";

function assinar(corpo: string, id = "msg_1", ts = Math.floor(AGORA / 1000), chave = CHAVE) {
  const sig = createHmac("sha256", chave).update(`${id}.${ts}.${corpo}`).digest("base64");
  return { id, timestamp: String(ts), assinatura: `v1,${sig}` };
}

function corpoDoAuth(
  over: {
    telefoneDaConta?: string | null;
    phone?: string;
    otp?: string;
    userId?: string;
    ip?: string | null;
    uuid?: string;
  } = {},
) {
  return JSON.stringify({
    metadata: {
      uuid: over.uuid ?? "0d4f1c9e-0000-4000-8000-000000000001",
      name: "send-sms",
      ...(over.ip === null ? {} : { ip_address: over.ip ?? IP }),
    },
    user: {
      id: over.userId ?? USER_ID,
      phone: over.telefoneDaConta === undefined ? "5561900000000" : over.telefoneDaConta,
    },
    sms: { otp: over.otp ?? OTP, phone: over.phone ?? DESTINO, sms_type: "phone_change" },
  });
}

function pedido(corpo: string, cab = assinar(corpo)) {
  return new Request("https://qa.example.invalid/api/public/hooks/auth-sms", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": cab.id,
      "webhook-timestamp": cab.timestamp,
      "webhook-signature": cab.assinatura,
    },
    body: corpo,
  });
}

type Chamada = { url: string; corpo: Record<string, unknown>; init?: RequestInit };
function provedor(resposta: () => Promise<Response> | Response) {
  const chamadas: Chamada[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    chamadas.push({ url: String(url), corpo: JSON.parse(String(init?.body)), init });
    return resposta();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, chamadas };
}
const okDoProvedor = () =>
  Response.json([{ situacao: "OK", codigo: "1", id: "1", descricao: "MENSAGEM NA FILA" }]);

function limitador(negar: (chave: string) => boolean = () => false) {
  const chaves: string[] = [];
  const limitar = vi.fn(
    async (chave: string, _limite: number, _janelaS: number, _sinal?: AbortSignal) => {
      chaves.push(chave);
      return negar(chave)
        ? { allowed: false, count: 99, retryAfter: 60 }
        : { allowed: true, count: 1, retryAfter: 0 };
    },
  );
  return { limitar, chaves };
}

/** Mesmas regras da 20261124002640, em memória (a prova no banco é o tests/sql). */
function entregasFalsas() {
  const estado = new Map<string, "enviando" | "enviado" | "falhou" | "incerto">();
  const concluidas: Array<[string, "enviado" | "falhou" | "incerto"]> = [];
  const entregas = {
    reservar: vi.fn(async (e: string) => {
      const atual = estado.get(e);
      if (atual === "enviado") return "ja_enviado" as const;
      if (atual === "incerto") return "incerto" as const;
      if (atual === "enviando") return "em_andamento" as const;
      estado.set(e, "enviando");
      return "reservado" as const;
    }),
    concluir: vi.fn(async (e: string, desfecho: "enviado" | "falhou" | "incerto") => {
      concluidas.push([e, desfecho]);
      if (estado.get(e) === "enviando") estado.set(e, desfecho);
    }),
  };
  return { entregas, estado, concluidas };
}

function tratar(req: Request, deps: Parameters<typeof hook.tratarHookSms>[1] = {}) {
  return hook.tratarHookSms(req, {
    agoraMs: AGORA,
    entregas: entregasFalsas().entregas,
    limitar: limitador().limitar,
    vez: async () => "livre",
    fetch: provedor(okDoProvedor).fetch,
    ...deps,
  });
}

/** Erro que o Auth repassa à tela: 200 com o corpo de erro. */
async function erroNaTela(r: Response) {
  expect(r.status).toBe(200);
  return ((await r.json()) as { error?: { http_code: number; message: string } }).error;
}

beforeEach(() => {
  registro.linhas.length = 0;
  vi.stubEnv("SUPABASE_SEND_SMS_HOOK_SECRET", SEGREDO);
  vi.stubEnv("SMSDEV_API_KEY", CHAVE_SMSDEV);
});
afterEach(() => vi.unstubAllEnvs());

describe("assinatura Standard Webhooks (auxiliar único)", () => {
  const corpo = '{"a":1}';
  const cab = assinar(corpo);

  it("confere o vetor oficial da especificação (interoperabilidade)", () => {
    // https://github.com/standard-webhooks/standard-webhooks (spec, exemplo de assinatura)
    expect(
      conferirAssinaturaStandardWebhooks(
        '{"test": 2432232314}',
        {
          id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
          timestamp: "1614265330",
          assinatura: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
        },
        "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
        1614265330 * 1000,
      ),
    ).toBe("ok");
  });

  it("assinatura certa: ok; corpo, id ou carimbo trocados: inválida", () => {
    expect(conferirAssinaturaStandardWebhooks(corpo, cab, SEGREDO, AGORA)).toBe("ok");
    expect(conferirAssinaturaStandardWebhooks('{"a":2}', cab, SEGREDO, AGORA)).toBe("invalida");
    expect(conferirAssinaturaStandardWebhooks(corpo, { ...cab, id: "msg_2" }, SEGREDO, AGORA)).toBe(
      "invalida",
    );
    const ts = String(Number(cab.timestamp) + 1);
    expect(
      conferirAssinaturaStandardWebhooks(corpo, { ...cab, timestamp: ts }, SEGREDO, AGORA),
    ).toBe("invalida");
  });

  it("outro segredo: inválida; lista com `|` aceita qualquer um (troca de segredo)", () => {
    expect(conferirAssinaturaStandardWebhooks(corpo, cab, OUTRA, AGORA)).toBe("invalida");
    expect(conferirAssinaturaStandardWebhooks(corpo, cab, `${OUTRA}|${SEGREDO}`, AGORA)).toBe("ok");
  });

  it("várias assinaturas no cabeçalho (como o Auth manda, separadas por `, `): basta uma certa", () => {
    const outra = `v1,${Buffer.alloc(32).toString("base64")}`;
    for (const sep of [" ", ", "]) {
      const varias = { ...cab, assinatura: `${outra}${sep}${cab.assinatura}` };
      expect(conferirAssinaturaStandardWebhooks(corpo, varias, SEGREDO, AGORA), sep).toBe("ok");
    }
  });

  it("assinatura de tamanho errado não lança nem confere", () => {
    for (const a of ["v1,AA", "v1,", `v1,${Buffer.alloc(64, 1).toString("base64")}`]) {
      expect(() =>
        conferirAssinaturaStandardWebhooks(corpo, { ...cab, assinatura: a }, SEGREDO, AGORA),
      ).not.toThrow();
      expect(
        conferirAssinaturaStandardWebhooks(corpo, { ...cab, assinatura: a }, SEGREDO, AGORA),
      ).not.toBe("ok");
    }
  });

  it("fora da tolerância, para trás e para a frente: expirada", () => {
    const passo = (JANELA_STANDARD_WEBHOOKS_S + 1) * 1000;
    expect(conferirAssinaturaStandardWebhooks(corpo, cab, SEGREDO, AGORA + passo)).toBe("expirada");
    expect(conferirAssinaturaStandardWebhooks(corpo, cab, SEGREDO, AGORA - passo)).toBe("expirada");
  });

  it("cabeçalho faltando ou malformado: formato", () => {
    expect(conferirAssinaturaStandardWebhooks(corpo, { ...cab, id: null }, SEGREDO, AGORA)).toBe(
      "formato",
    );
    expect(
      conferirAssinaturaStandardWebhooks(corpo, { ...cab, timestamp: "1e9" }, SEGREDO, AGORA),
    ).toBe("formato");
    expect(
      conferirAssinaturaStandardWebhooks(corpo, { ...cab, assinatura: "v2,abc" }, SEGREDO, AGORA),
    ).toBe("formato");
  });

  it("segredo ausente, vazio ou malformado nunca confere: sem_segredo", () => {
    for (const s of [
      undefined,
      "",
      "   ",
      "whsec_",
      "v1,whsec_!!!",
      "v1,qualquer",
      "v1,whsec_YWJj",
    ]) {
      expect(conferirAssinaturaStandardWebhooks(corpo, cab, s, AGORA), String(s)).toBe(
        "sem_segredo",
      );
    }
  });
});

describe("hook de SMS do Auth: envio", () => {
  it("assinatura válida e chave presente: envia pelo dublê com o código e responde 200 {}", async () => {
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    const r = await tratar(pedido(corpoDoAuth()), { fetch: p.fetch, entregas: e.entregas });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({});
    expect(p.chamadas).toHaveLength(1);
    expect(p.chamadas[0]!.url).toBe(URL_SMSDEV);
    expect(p.chamadas[0]!.corpo).toEqual({
      key: CHAVE_SMSDEV,
      type: 9,
      number: DESTINO,
      msg: textoDoSms(OTP),
    });
    expect(e.concluidas).toEqual([[expect.stringMatching(/^[0-9a-f]{64}$/), "enviado"]]);
    expect(textoDoSms(OTP).length).toBeLessThanOrEqual(160);
    expect(textoDoSms(OTP)).toMatch(/^[\x20-\x7e]+$/);
  });

  it("nada sensível no registro: nem código, nem número inteiro, nem chave, nem conta, nem IP", async () => {
    await tratar(pedido(corpoDoAuth()));
    await tratar(pedido(corpoDoAuth()), {
      fetch: provedor(() =>
        Response.json({ situacao: "ERRO", descricao: `falhou ${DESTINO} ${OTP}` }),
      ).fetch,
    });
    await tratar(pedido(corpoDoAuth()), { limitar: limitador(() => true).limitar });
    const tudo = registro.linhas.join("\n");
    expect(registro.linhas.length).toBeGreaterThanOrEqual(3);
    for (const proibido of [OTP, DESTINO, DESTINO.slice(2), CHAVE_SMSDEV, USER_ID, SEGREDO, IP]) {
      expect(tudo).not.toContain(proibido);
    }
    expect(tudo).toContain("4321");
  });

  it("sem o segredo do hook: SMS indisponível na tela e nada enviado", async () => {
    vi.stubEnv("SUPABASE_SEND_SMS_HOOK_SECRET", "");
    const p = provedor(okDoProvedor);
    const r = await tratar(pedido(corpoDoAuth()), { fetch: p.fetch });
    expect(await erroNaTela(r)).toEqual({ http_code: 503, message: MENSAGEM_SMS_INDISPONIVEL });
    expect(p.chamadas).toHaveLength(0);
  });

  it("segredo malformado no ambiente: fecha, nunca aceita qualquer assinatura", async () => {
    vi.stubEnv("SUPABASE_SEND_SMS_HOOK_SECRET", "v1,whsec_");
    const p = provedor(okDoProvedor);
    const r = await tratar(pedido(corpoDoAuth()), { fetch: p.fetch });
    expect((await erroNaTela(r))?.message).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(p.chamadas).toHaveLength(0);
  });

  it("assinatura inválida, vencida ou ausente: 401 sem detalhe, sem reserva, limite ou provedor", async () => {
    const corpo = corpoDoAuth();
    const p = provedor(okDoProvedor);
    const l = limitador();
    const e = entregasFalsas();
    const pedidos = [
      pedido(corpo, assinar(corpo, "msg_1", Math.floor(AGORA / 1000), Buffer.alloc(32, 1))),
      pedido(corpo, assinar(corpo, "msg_1", Math.floor(AGORA / 1000) - 3600)),
      pedido(corpo, { id: "msg_1", timestamp: String(Math.floor(AGORA / 1000)), assinatura: "" }),
      pedido(corpoDoAuth({ phone: "5511999990000" }), assinar(corpo)),
    ];
    for (const req of pedidos) {
      const r = await tratar(req, { fetch: p.fetch, limitar: l.limitar, entregas: e.entregas });
      expect(r.status).toBe(401);
      expect(JSON.stringify(await r.json())).not.toMatch(/assinatura|segredo/i);
    }
    expect(p.chamadas).toHaveLength(0);
    expect(l.limitar).not.toHaveBeenCalled();
    expect(e.entregas.reservar).not.toHaveBeenCalled();
  });

  it("corpo fora do formato (sem conta, código ou número): 400 e nada enviado", async () => {
    const p = provedor(okDoProvedor);
    for (const corpo of [
      "não é json",
      JSON.stringify({ user: { id: USER_ID }, sms: { phone: DESTINO } }),
      corpoDoAuth({ otp: "12a456" }),
      corpoDoAuth({ userId: "nao-e-uuid" }),
      JSON.stringify({ user: { id: USER_ID }, sms: { otp: OTP } }),
    ]) {
      const r = await tratar(pedido(corpo), { fetch: p.fetch });
      expect(r.status, corpo).toBe(400);
    }
    expect(p.chamadas).toHaveLength(0);
  });

  it("número fora do Brasil (+7 de mesmos dígitos, DDD inválido): mensagem na tela e nada enviado", async () => {
    const p = provedor(okDoProvedor);
    for (const phone of [
      "79991234567",
      "+79991234567",
      "5501987654321",
      "14155550100",
      // 8 dígitos começando em 0 ou 1 não é fixo (2 a 5) nem celular (6 a 9)
      "556101234567",
      "556111234567",
      // DDD inexistente, com assinante válido (DDD começando em 0 ou terminando em 0)
      "550198765432",
      "559098765432",
      // 9 dígitos que não começam por 9 não são celular
      "5561812345678",
    ]) {
      const r = await tratar(pedido(corpoDoAuth({ phone })), { fetch: p.fetch });
      expect(await erroNaTela(r), phone).toEqual({
        http_code: 422,
        message: MENSAGEM_SMS_FORA_DO_BRASIL,
      });
    }
    expect(p.chamadas).toHaveLength(0);
  });

  it("celular antigo sem o nono dígito (R49): o provedor recebe o número canônico, com o 9", async () => {
    for (const phone of ["556198765432", "+556198765432", "5561998765432"]) {
      const p = provedor(okDoProvedor);
      const r = await tratar(pedido(corpoDoAuth({ phone })), {
        fetch: p.fetch,
        entregas: entregasFalsas().entregas,
      });
      expect(r.status, phone).toBe(200);
      expect(p.chamadas, phone).toHaveLength(1);
      // nunca o número cru: 556198765432 ganha o 9 e vira o mesmo de 5561998765432
      expect(p.chamadas[0]!.corpo, phone).toMatchObject({ number: "5561998765432" });
    }
    // o que fica gravado também é o número canônico: a contagem por número (o limite
    // que protege o aparelho) é a MESMA para as três formas, e outro número é outra
    // um limitador que CONTA por chave, compartilhado entre os pedidos
    const contagem = new Map<string, number>();
    const contador = vi.fn(async (chave: string, limite: number) => {
      const n = (contagem.get(chave) ?? 0) + 1;
      contagem.set(chave, n);
      return { allowed: n <= limite, count: n, retryAfter: 0 };
    });
    const outraConta = "22222222-2222-4222-8222-222222222222"; // o limite por conta não esconde o do número
    for (const [phone, userId] of [
      ["5561998765432", USER_ID],
      ["556198765432", USER_ID],
      ["+556198765432", USER_ID],
      ["5561998765431", outraConta],
    ] as const) {
      await tratar(pedido(corpoDoAuth({ phone, userId })), {
        fetch: provedor(okDoProvedor).fetch,
        entregas: entregasFalsas().entregas,
        limitar: contador,
      });
    }
    const porNumero = [...contagem.entries()].filter(([c]) => c.startsWith("auth-sms:numero:"));
    // duas chaves: o número canônico (as três formas somam 3 no MESMO contador) e o outro
    expect(porNumero.map(([, n]) => n).sort()).toEqual([1, 3]);
    // o prefixo 7 (rádio) também ganhou o 9; fixo (2 a 5) segue como está
    const radio = provedor(okDoProvedor);
    await tratar(pedido(corpoDoAuth({ phone: "556171234567" })), {
      fetch: radio.fetch,
      entregas: entregasFalsas().entregas,
    });
    expect(radio.chamadas[0]!.corpo).toMatchObject({ number: "5561971234567" });
    const fixo = provedor(okDoProvedor);
    await tratar(pedido(corpoDoAuth({ phone: "556133334444" })), {
      fetch: fixo.fetch,
      entregas: entregasFalsas().entregas,
    });
    expect(fixo.chamadas[0]!.corpo).toMatchObject({ number: "556133334444" });
  });

  it("código para o número que a conta já tem é login por SMS: nada sai (3377)", async () => {
    // o corpo é o do login pedido direto ao Auth; o tipo não ajuda, o Auth não o preenche
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    const r = await tratar(pedido(corpoDoAuth({ telefoneDaConta: DESTINO })), {
      fetch: p.fetch,
      entregas: e.entregas,
    });
    expect((await erroNaTela(r))?.message).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(p.chamadas).toHaveLength(0);
    expect(e.entregas.reservar).not.toHaveBeenCalled();
  });

  it.each(["", null])("conta sem telefone (%j) cadastra o primeiro: o SMS sai", async (vazio) => {
    const p = provedor(okDoProvedor);
    await tratar(pedido(corpoDoAuth({ telefoneDaConta: vazio })), {
      fetch: p.fetch,
      entregas: entregasFalsas().entregas,
    });
    expect(p.chamadas).toHaveLength(1);
  });

  it("sem a chave da SMS Dev: SMS indisponível, sem reserva, sem limite e sem provedor", async () => {
    vi.stubEnv("SMSDEV_API_KEY", "");
    const p = provedor(okDoProvedor);
    const l = limitador();
    const e = entregasFalsas();
    const r = await tratar(pedido(corpoDoAuth()), {
      fetch: p.fetch,
      limitar: l.limitar,
      entregas: e.entregas,
    });
    expect((await erroNaTela(r))?.message).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(p.chamadas).toHaveLength(0);
    expect(l.limitar).not.toHaveBeenCalled();
    expect(e.entregas.reservar).not.toHaveBeenCalled();
  });

  it("recusa CONFIRMADA (situação ERRO ou HTTP 4xx): indisponível e a entrega fica como falha (a repetição pode enviar)", async () => {
    const respostas: Array<() => Response> = [
      () => Response.json({ situacao: "ERRO", codigo: "500", descricao: "SALDO INSUFICIENTE" }),
      () => Response.json([{ situacao: "ERRO" }]),
      () => new Response("chave inválida", { status: 401 }),
      () => Response.json([{ situacao: "OK" }], { status: 400 }),
    ];
    for (const resposta of respostas) {
      const p = provedor(resposta);
      const e = entregasFalsas();
      const r = await tratar(pedido(corpoDoAuth()), { fetch: p.fetch, entregas: e.entregas });
      expect(await erroNaTela(r)).toEqual({ http_code: 502, message: MENSAGEM_SMS_INDISPONIVEL });
      expect(p.chamadas).toHaveLength(1);
      expect(e.concluidas.map(([, d]) => d)).toEqual(["falhou"]);
    }
  });

  it("resultado INCERTO (5xx, corpo ilegível ou fora do formato, prazo, rede): indisponível, sem nova tentativa e a entrega fica incerto (nunca liberada)", async () => {
    const erroDe = (nome: string) => () => {
      const e = new Error("falhou");
      e.name = nome;
      throw e;
    };
    const respostas: Array<() => Response> = [
      () => new Response("falhou", { status: 500 }),
      () => Response.json([{ situacao: "OK" }], { status: 503 }),
      () => new Response("{quebrado", { status: 200 }),
      () => Response.json([{ situacao: "OK" }, { situacao: "OK" }]),
      () => Response.json([{ situacao: "OK" }, { situacao: "ERRO" }]),
      () => Response.json({}),
      erroDe("TimeoutError"),
      erroDe("TypeError"),
    ];
    for (const [i, resposta] of respostas.entries()) {
      const p = provedor(resposta);
      const e = entregasFalsas();
      const r = await tratar(pedido(corpoDoAuth()), { fetch: p.fetch, entregas: e.entregas });
      expect(await erroNaTela(r), String(i)).toEqual({
        http_code: 502,
        message: MENSAGEM_SMS_INDISPONIVEL,
      });
      expect(p.chamadas, String(i)).toHaveLength(1);
      expect(
        e.concluidas.map(([, d]) => d),
        String(i),
      ).toEqual(["incerto"]);
      expect([...e.estado.values()], String(i)).toEqual(["incerto"]);
    }
  });

  it("o envio usa prazo curto (sinal de tempo limite) e não segue redirecionamento", async () => {
    const p = provedor(okDoProvedor);
    await tratar(pedido(corpoDoAuth()), { fetch: p.fetch });
    expect(p.chamadas[0]!.init?.signal).toBeInstanceOf(AbortSignal);
    expect(p.chamadas[0]!.init?.redirect).toBe("error");
  });

  it("a rota entrega o pedido ao tratamento (sem segredo: SMS indisponível)", async () => {
    vi.stubEnv("SUPABASE_SEND_SMS_HOOK_SECRET", "");
    const { Route } = await import("@/routes/api/public/hooks/auth-sms");
    const post = (
      Route.options.server as { handlers: { POST: (c: { request: Request }) => Promise<Response> } }
    ).handlers.POST;
    expect((await erroNaTela(await post({ request: pedido(corpoDoAuth()) })))?.message).toBe(
      MENSAGEM_SMS_INDISPONIVEL,
    );
  });
});

describe("hook de SMS do Auth: entrega repetida (decisão do orquestrador)", () => {
  it("repetição depois de SUCESSO: 200 sem reenviar, mesmo com webhook-id novo (o Auth troca o id a cada tentativa)", async () => {
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    const corpo = corpoDoAuth();
    const deps = { fetch: p.fetch, entregas: e.entregas };
    expect((await tratar(pedido(corpo, assinar(corpo, "msg_a")), deps)).status).toBe(200);
    const r = await tratar(pedido(corpo, assinar(corpo, "msg_b")), deps);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({});
    expect(p.chamadas).toHaveLength(1);
  });

  it("repetição depois de FALHA: tenta enviar de novo", async () => {
    let vez = 0;
    const p = provedor(() => (++vez === 1 ? Response.json({ situacao: "ERRO" }) : okDoProvedor()));
    const e = entregasFalsas();
    const corpo = corpoDoAuth();
    const deps = { fetch: p.fetch, entregas: e.entregas };
    expect(
      (await erroNaTela(await tratar(pedido(corpo, assinar(corpo, "msg_a")), deps)))?.http_code,
    ).toBe(502);
    const r = await tratar(pedido(corpo, assinar(corpo, "msg_b")), deps);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({});
    expect(p.chamadas).toHaveLength(2);
  });

  it("repetição DURANTE o envio: 503 com Retry-After (o Auth repete) e nunca dois SMS ao mesmo tempo", async () => {
    let liberar: () => void = () => undefined;
    const p = provedor(
      () =>
        new Promise<Response>((ok) => {
          liberar = () => ok(okDoProvedor());
        }),
    );
    const e = entregasFalsas();
    const corpo = corpoDoAuth();
    const deps = { fetch: p.fetch, entregas: e.entregas };
    const primeira = tratar(pedido(corpo, assinar(corpo, "msg_a")), deps);
    await vi.waitFor(() => expect(p.chamadas).toHaveLength(1));
    const segunda = await tratar(pedido(corpo, assinar(corpo, "msg_b")), deps);
    expect(segunda.status).toBe(503);
    expect(segunda.headers.get("retry-after")).toBe("1");
    expect(p.chamadas).toHaveLength(1);
    liberar();
    expect((await primeira).status).toBe(200);
    // e, terminada com sucesso, a próxima repetição não reenvia
    expect((await tratar(pedido(corpo, assinar(corpo, "msg_c")), deps)).status).toBe(200);
    expect(p.chamadas).toHaveLength(1);
  });

  it("provedor aceita mas a resposta se perde (prazo): a repetição NÃO reenvia, nem depois (entrega incerta)", async () => {
    let vez = 0;
    const p = provedor(() => {
      vez++;
      const e = new Error("prazo");
      e.name = "TimeoutError";
      throw e; // o SMS saiu do lado de lá; só a resposta se perdeu
    });
    const e = entregasFalsas();
    const corpo = corpoDoAuth();
    const deps = { fetch: p.fetch, entregas: e.entregas };
    expect(
      (await erroNaTela(await tratar(pedido(corpo, assinar(corpo, "msg_a")), deps)))?.http_code,
    ).toBe(502);
    for (const id of ["msg_b", "msg_c"]) {
      const repeticao = await tratar(pedido(corpo, assinar(corpo, id)), deps);
      expect(await erroNaTela(repeticao)).toEqual({
        http_code: 502,
        message: MENSAGEM_SMS_INDISPONIVEL,
      });
    }
    expect(vez).toBe(1);
  });

  it("troca do segredo (antigo -> antigo|novo): a mesma entrega continua reconhecida e os limites não zeram", async () => {
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    const l = limitador();
    const corpo = corpoDoAuth();
    const deps = { fetch: p.fetch, entregas: e.entregas, limitar: l.limitar };
    await tratar(pedido(corpo, assinar(corpo, "msg_a")), deps);
    const chavesAntes = [...l.chaves];
    vi.stubEnv("SUPABASE_SEND_SMS_HOOK_SECRET", `${SEGREDO}|${OUTRA}`);
    const r = await tratar(pedido(corpo, assinar(corpo, "msg_b")), deps);
    expect(r.status).toBe(200);
    expect(p.chamadas).toHaveLength(1);
    l.chaves.length = 0;
    await tratar(pedido(corpoDoAuth({ otp: "222333" })), deps);
    expect(l.chaves).toEqual(chavesAntes);
    expect(chavesAntes).toContain(`auth-sms:conta:${hook.resumoEstavel(`conta:${USER_ID}`)}`);
  });

  it("outro pedido (outro código ou outro uuid do Auth) não é a mesma entrega", async () => {
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    const deps = { fetch: p.fetch, entregas: e.entregas };
    await tratar(pedido(corpoDoAuth()), deps);
    await tratar(pedido(corpoDoAuth({ otp: "123987" })), deps);
    await tratar(pedido(corpoDoAuth({ uuid: "0d4f1c9e-0000-4000-8000-000000000002" })), deps);
    expect(p.chamadas).toHaveLength(3);
  });

  it("banco fora na reserva: SMS indisponível, nunca sucesso sem SMS", async () => {
    const p = provedor(okDoProvedor);
    const r = await tratar(pedido(corpoDoAuth()), {
      fetch: p.fetch,
      entregas: {
        reservar: async () => {
          throw new Error("banco fora");
        },
        concluir: async () => undefined,
      },
    });
    expect(await erroNaTela(r)).toEqual({ http_code: 503, message: MENSAGEM_SMS_INDISPONIVEL });
    expect(p.chamadas).toHaveLength(0);
  });

  it("falha ao registrar o sucesso não muda a resposta (o SMS já saiu)", async () => {
    const p = provedor(okDoProvedor);
    const r = await tratar(pedido(corpoDoAuth()), {
      fetch: p.fetch,
      entregas: {
        reservar: async () => "reservado",
        concluir: async () => {
          throw new Error("banco fora");
        },
      },
    });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({});
  });
});

describe("hook de SMS do Auth: limites e teto de custo", () => {
  it("por conta, por número, por dia, por IP e teto global, antes do provedor; tudo só como resumo", async () => {
    const l = limitador();
    await tratar(pedido(corpoDoAuth()), { limitar: l.limitar });
    const pares = l.limitar.mock.calls.map((c) => [c[0], c[1], c[2]] as const);
    const de = (prefixo: string) => pares.find(([k]) => k.startsWith(prefixo))?.slice(1);
    expect(de("auth-sms:conta:")).toEqual([3, 600]);
    expect(de("auth-sms:numero:")).toEqual([3, 600]);
    expect(de("auth-sms:conta-dia:")).toEqual([10, 86_400]);
    expect(de("auth-sms:ip:")).toEqual([LIMITES_SMS.porIp.limite, LIMITES_SMS.porIp.janelaS]);
    expect(de("auth-sms:ip-dia:")).toEqual([
      LIMITES_SMS.porIpDia.limite,
      LIMITES_SMS.porIpDia.janelaS,
    ]);
    expect(de("auth-sms:global-hora")).toEqual([120, 3600]);
    expect(de("auth-sms:global-dia")).toEqual([600, 86_400]);
    // os tetos globais por último (só contam pedidos que passaram nos outros)
    expect(l.chaves.slice(-2)).toEqual(["auth-sms:global-hora", "auth-sms:global-dia"]);
    for (const k of l.chaves) {
      for (const proibido of [DESTINO.slice(2), USER_ID, IP]) expect(k).not.toContain(proibido);
    }
  });

  it("sem IP no pedido, todos caem num balde só (falha fechada) e os outros limites continuam", async () => {
    const l = limitador();
    await tratar(pedido(corpoDoAuth({ ip: null })), { limitar: l.limitar });
    const pares = l.limitar.mock.calls.map((c) => [c[0], c[1], c[2]] as const);
    expect(pares).toContainEqual([
      "auth-sms:ip:sem-ip",
      LIMITES_SMS.porIp.limite,
      LIMITES_SMS.porIp.janelaS,
    ]);
    expect(pares).toContainEqual([
      "auth-sms:ip-dia:sem-ip",
      LIMITES_SMS.porIpDia.limite,
      LIMITES_SMS.porIpDia.janelaS,
    ]);
    expect(l.chaves).toContain("auth-sms:global-dia");
  });

  it("cada limite estourado: muitas tentativas, nada enviado e a entrega fica como falha", async () => {
    for (const negado of [
      "auth-sms:conta:",
      "auth-sms:numero:",
      "auth-sms:conta-dia:",
      "auth-sms:ip:",
      "auth-sms:ip-dia:",
      "auth-sms:global-hora",
      "auth-sms:global-dia",
    ]) {
      const p = provedor(okDoProvedor);
      const e = entregasFalsas();
      const r = await tratar(pedido(corpoDoAuth()), {
        fetch: p.fetch,
        entregas: e.entregas,
        limitar: limitador((k) => k.startsWith(negado)).limitar,
      });
      expect(await erroNaTela(r), negado).toEqual({
        http_code: 429,
        message: "Muitas tentativas. Tente de novo em 1 minuto.",
      });
      expect(p.chamadas, negado).toHaveLength(0);
      expect(
        e.concluidas.map(([, d]) => d),
        negado,
      ).toEqual(["falhou"]);
    }
  });

  it("limitador que lança: SMS indisponível e nada enviado", async () => {
    const p = provedor(okDoProvedor);
    const r = await tratar(pedido(corpoDoAuth()), {
      fetch: p.fetch,
      limitar: async () => {
        throw new Error("banco fora");
      },
    });
    expect((await erroNaTela(r))?.http_code).toBe(503);
    expect(p.chamadas).toHaveLength(0);
  });
});

describe("hook de SMS do Auth: o banco diz antes se recusaria a troca (3572)", () => {
  async function comVez(vez: () => Promise<"livre" | "pode" | "ja_enviado" | "sem_liberacao">) {
    const p = provedor(okDoProvedor);
    const l = limitador();
    const e = entregasFalsas();
    const pergunta = vi.fn(vez);
    const r = await tratar(pedido(corpoDoAuth({ phone: `+${DESTINO}` })), {
      fetch: p.fetch,
      limitar: l.limitar,
      entregas: e.entregas,
      vez: pergunta,
    });
    return { p, l, e, r, pergunta };
  }

  it.each(["livre", "pode"] as const)("%s: conta e manda", async (vez) => {
    const { p, l, pergunta } = await comVez(async () => vez);
    expect(p.chamadas).toHaveLength(1);
    expect(l.chaves).not.toHaveLength(0);
    // só os dígitos, como a liberação guarda
    expect(pergunta).toHaveBeenCalledWith(USER_ID, DESTINO, expect.any(AbortSignal));
  });

  it.each([
    ["sem_liberacao", 403, MENSAGEM_SMS_TENTE_DE_NOVO],
    ["ja_enviado", 409, MENSAGEM_SMS_JA_PEDIDO],
  ] as const)("ATAQUE: %s: nada enviado e nenhum limite gasto", async (vez, http_code, message) => {
    const { p, l, e, r } = await comVez(async () => vez);
    expect(await erroNaTela(r)).toEqual({ http_code, message });
    expect(p.chamadas).toHaveLength(0);
    expect(l.chaves).toEqual([]);
    expect(e.concluidas.map(([, d]) => d)).toEqual(["falhou"]);
  });

  it("banco fora do ar na pergunta: recusa sem enviar, e diz para tentar de novo", async () => {
    const { p, l, r } = await comVez(async () => {
      throw new Error("banco fora");
    });
    expect(await erroNaTela(r)).toEqual({ http_code: 503, message: MENSAGEM_SMS_TENTE_DE_NOVO });
    expect(p.chamadas).toHaveLength(0);
    expect(l.chaves).toEqual([]);
  });

  it("a espera diz o tempo que falta, sem dizer menos do que é", () => {
    expect([1, 60, 61, 3540, 3541, 86_400].map(mensagemDeEspera)).toEqual(
      ["1 minuto", "1 minuto", "2 minutos", "59 minutos", "1 hora", "24 horas"].map(
        (t) => `Muitas tentativas. Tente de novo em ${t}.`,
      ),
    );
  });
});

describe("hook de SMS do Auth: orçamento de tempo e corpo", () => {
  it("banco lento esgota o orçamento: o SMS não começa, e sem tempo nem para gravar a reserva fica para vencer sozinha", async () => {
    let agora = 0;
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    const r = await tratar(pedido(corpoDoAuth()), {
      fetch: p.fetch,
      entregas: e.entregas,
      relogio: () => agora,
      limitar: async () => {
        agora += 800; // 7 limites x 800 ms > orçamento
        return { allowed: true, count: 1, retryAfter: 0 };
      },
    });
    expect((await erroNaTela(r))?.message).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(p.chamadas).toHaveLength(0);
    // nada é gravado depois do prazo; a reserva vence em 15 s (regra da 2640)
    expect(e.concluidas).toEqual([]);
  });

  it("sobra pouco (abaixo do mínimo, mas positivo): o SMS não começa", async () => {
    let agora = 0;
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    const r = await tratar(pedido(corpoDoAuth()), {
      fetch: p.fetch,
      entregas: e.entregas,
      relogio: () => agora,
      limitar: async () => {
        agora += 500; // 7 x 500 ms: sobram 1000 ms, menos que o mínimo para enviar
        return { allowed: true, count: 1, retryAfter: 0 };
      },
    });
    expect(ORCAMENTO_MS - 7 * 500).toBeLessThan(MINIMO_PARA_ENVIAR_MS);
    expect(ORCAMENTO_MS - 7 * 500).toBeGreaterThan(300);
    expect((await erroNaTela(r))?.message).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(p.chamadas).toHaveLength(0);
    expect(e.concluidas.map(([, d]) => d)).toEqual(["falhou"]);
  });

  it("com tempo de sobra, o prazo do provedor é o da SMS Dev; perto do fim, encolhe", async () => {
    const prazos: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    const espiao = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      prazos.push(ms);
      return real(ms);
    });
    try {
      let agora = 0;
      await tratar(pedido(corpoDoAuth()), { relogio: () => agora });
      expect(prazos).toContain(PRAZO_SMSDEV_MS);
      prazos.length = 0;
      await tratar(pedido(corpoDoAuth({ otp: "999111" })), {
        relogio: () => agora,
        limitar: async () => {
          agora += 400;
          return { allowed: true, count: 1, retryAfter: 0 };
        },
      });
      const restanteNoEnvio = ORCAMENTO_MS - 7 * 400;
      expect(restanteNoEnvio).toBeGreaterThanOrEqual(MINIMO_PARA_ENVIAR_MS);
      expect(prazos).toContain(restanteNoEnvio - hook.RESERVA_PARA_CONCLUIR_MS);
    } finally {
      espiao.mockRestore();
    }
  });

  it("gravar o desfecho cabe no prazo final: a conclusão recebe só o que sobra, e sem sobra nada é gravado", async () => {
    const prazos: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    const espiao = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      prazos.push(ms);
      return real(ms);
    });
    try {
      // o envio leva o relógio a 4000 ms: sobram 500 ms para gravar o sucesso
      let agora = 0;
      const e = entregasFalsas();
      const devagar = provedor(() => {
        agora = 4000;
        return okDoProvedor();
      });
      const r = await tratar(pedido(corpoDoAuth()), {
        relogio: () => agora,
        fetch: devagar.fetch,
        entregas: e.entregas,
      });
      expect(r.status).toBe(200);
      expect(e.concluidas.map(([, d]) => d)).toEqual(["enviado"]);
      expect(prazos.at(-1)).toBe(ORCAMENTO_MS - 4000);

      // o envio leva o relógio ao fim: não grava (a reserva vence sozinha) e responde
      agora = 0;
      const e2 = entregasFalsas();
      const noFim = provedor(() => {
        agora = ORCAMENTO_MS - 10;
        return okDoProvedor();
      });
      const r2 = await tratar(pedido(corpoDoAuth({ otp: "777888" })), {
        relogio: () => agora,
        fetch: noFim.fetch,
        entregas: e2.entregas,
      });
      expect(r2.status).toBe(200);
      expect(e2.concluidas).toEqual([]);
    } finally {
      espiao.mockRestore();
    }
  });

  it("corpo que chega devagar: 408 dentro do orçamento, sem assinatura nem envio", async () => {
    const p = provedor(okDoProvedor);
    const e = entregasFalsas();
    // o relógio pula para perto do fim logo depois do início: sobram 20 ms
    let chamadas = 0;
    const relogio = () => (chamadas++ === 0 ? 0 : ORCAMENTO_MS - 20);
    const parado = new ReadableStream<Uint8Array>({ pull() {} }); // nunca manda nada
    const lento = new Request("https://qa.example.invalid/api/public/hooks/auth-sms", {
      method: "POST",
      body: parado,
      duplex: "half",
    } as RequestInit);
    const inicio = Date.now();
    const r = await tratar(lento, { fetch: p.fetch, entregas: e.entregas, relogio });
    expect(r.status).toBe(408);
    expect(Date.now() - inicio).toBeLessThan(2000);
    expect(p.chamadas).toHaveLength(0);
    expect(e.entregas.reservar).not.toHaveBeenCalled();
  });

  it("corpo grande demais, com ou sem Content-Length, em bytes: 413 sem ler tudo", async () => {
    const p = provedor(okDoProvedor);
    // multibyte: 40 mil "é" são 80 KB (o tamanho é em bytes, não em caracteres)
    const grande = JSON.stringify({ x: "é".repeat(40_000) });
    expect((await tratar(pedido(grande), { fetch: p.fetch })).status).toBe(413);

    let lidos = 0;
    const pedaco = new Uint8Array(16 * 1024).fill(97);
    const fluxo = new ReadableStream<Uint8Array>({
      pull(c) {
        lidos += pedaco.byteLength;
        if (lidos > 1024 * 1024) c.close();
        else c.enqueue(pedaco);
      },
    });
    // duplex é exigido pelo Node para corpo em fluxo
    const semTamanho = new Request("https://qa.example.invalid/api/public/hooks/auth-sms", {
      method: "POST",
      body: fluxo,
      duplex: "half",
    } as RequestInit);
    expect((await tratar(semTamanho, { fetch: p.fetch })).status).toBe(413);
    expect(lidos).toBeLessThanOrEqual(128 * 1024);
    expect(p.chamadas).toHaveLength(0);
  });

  it("conexão cortada no meio do corpo: 400, não erro do servidor", async () => {
    const cortado = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([0x7b]));
        c.error(new TypeError("terminated"));
      },
    });
    const r = await tratar(
      new Request("https://qa.example.invalid/api/public/hooks/auth-sms", {
        method: "POST",
        body: cortado,
        duplex: "half",
      } as RequestInit),
    );
    expect(r.status).toBe(400);
  });

  it("limites que comem o orçamento: para antes do próximo e não envia", async () => {
    let agora = 0;
    const p = provedor(okDoProvedor);
    const l = vi.fn(async () => {
      agora += ORCAMENTO_MS; // o primeiro limite já gasta tudo
      return { allowed: true, count: 1, retryAfter: 0 };
    });
    const r = await tratar(pedido(corpoDoAuth()), {
      fetch: p.fetch,
      relogio: () => agora,
      limitar: l,
    });
    expect((await erroNaTela(r))?.message).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(l).toHaveBeenCalledTimes(1);
    expect(p.chamadas).toHaveLength(0);
  });

  it("UTF-8 inválido no corpo: 400", async () => {
    const r = await tratar(
      new Request("https://qa.example.invalid/api/public/hooks/auth-sms", {
        method: "POST",
        body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
      }),
    );
    expect(r.status).toBe(400);
  });
});
