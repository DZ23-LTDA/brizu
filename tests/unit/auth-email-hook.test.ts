/**
 * Send Email Hook do Auth (item 1.317). O ataque: com uma sessão aberta, pedir ao Auth a troca de e-mail e fazê-lo mandar mensagens para
 * endereços escolhidos até ninguém mais receber o "esqueci a senha".
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
const registro = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/infra/logger", () => ({ logger: registro }));

const { AVISOS_POR_CONTA, LIMITES_POR_IP, tratarHookDeEmail } =
  await import("@/lib/email/hook-do-auth.server");

const CHAVE = Buffer.alloc(32, 5);
const AGORA = Date.parse("2026-12-29T12:30:00Z");
const CONTA = "6481a5c1-3d37-4a56-9f6a-bee08c554965";
const LINK = "a".repeat(56);
const DONA = "dona@exemplo.test";

type Pedido = {
  tipo?: string;
  email?: string;
  antigo?: string;
  conta?: string;
  ip?: string | null;
  link?: string;
  uuid?: string;
};
let n = 0;
function corpo(p: Pedido = {}) {
  return JSON.stringify({
    metadata: {
      uuid: p.uuid ?? `u${++n}`,
      ...(p.ip === null ? {} : { ip_address: p.ip ?? "203.0.113.7" }),
    },
    user: { id: p.conta ?? CONTA, email: p.email ?? DONA },
    email_data: {
      token: "123456",
      token_hash: p.link ?? LINK,
      redirect_to: "https://brizu.exemplo.test/auth/callback?a=1&b=2",
      email_action_type: p.tipo ?? "recovery",
      site_url: "http://localhost:9999",
      token_new: "",
      token_hash_new: "",
      old_email: p.antigo ?? "",
    },
  });
}
function pedido(texto: string, { chave = CHAVE, ts = Math.floor(AGORA / 1000) } = {}) {
  const assinatura = createHmac("sha256", chave).update(`m1.${ts}.${texto}`).digest("base64");
  return new Request("https://qa.example.invalid/api/public/hooks/auth-email", {
    method: "POST",
    headers: {
      "webhook-id": "m1",
      "webhook-timestamp": String(ts),
      "webhook-signature": `v1,${assinatura}`,
    },
    body: texto,
  });
}

/** As regras de rate_limit_check, em memória. */
function banco() {
  const contagem = new Map<string, number>();
  const limitar = vi.fn(async (chave: string, limite: number) => {
    const count = (contagem.get(chave) ?? 0) + 1;
    contagem.set(chave, count);
    return { allowed: count <= limite, count, retryAfter: 60 };
  });
  const esquecer = vi.fn(async (chave: string) => void contagem.delete(chave));
  return { contagem, limitar, esquecer };
}
type Deps = NonNullable<Parameters<typeof tratarHookDeEmail>[1]>;
function cena(deps: Deps = {}) {
  const b = banco();
  const enviar = vi.fn<NonNullable<Deps["enviar"]>>(async () => ({ ok: true, id: "x" }));
  const avisar = vi.fn<NonNullable<Deps["avisar"]>>(async () => {});
  const tratar = (texto: string, comoAssina?: Parameters<typeof pedido>[1]) =>
    tratarHookDeEmail(pedido(texto, comoAssina), {
      agoraMs: AGORA,
      limitar: b.limitar,
      esquecer: b.esquecer,
      enviar,
      avisar,
      ...deps,
    });
  return { ...b, enviar, avisar, tratar };
}
const erro = async (r: Response) =>
  ((await r.json()) as { error?: { http_code: number } }).error?.http_code;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SUPABASE_SEND_EMAIL_HOOK_SECRET", `v1,whsec_${CHAVE.toString("base64")}`);
  vi.stubEnv("SUPABASE_URL", "https://projeto.exemplo.test");
  vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.exemplo.test");
});
afterEach(() => vi.unstubAllEnvs());

describe("quem pode pedir", () => {
  it.each([
    ["assinatura de outro segredo", { chave: Buffer.alloc(32, 6) }],
    ["pedido de 10 minutos atrás", { ts: Math.floor(AGORA / 1000) - 600 }],
  ])("ATAQUE, %s: 401 e nada sai", async (_nome, como) => {
    const c = cena();
    expect((await c.tratar(corpo(), como)).status).toBe(401);
    expect(c.enviar).not.toHaveBeenCalled();
    expect(c.limitar).not.toHaveBeenCalled();
  });

  it("sem o segredo configurado, nada sai", async () => {
    vi.stubEnv("SUPABASE_SEND_EMAIL_HOOK_SECRET", "");
    const c = cena();
    expect(await erro(await c.tratar(corpo()))).toBe(503);
    expect(c.enviar).not.toHaveBeenCalled();
  });

  it("corpo assinado mas fora do formato: 400", async () => {
    const c = cena();
    expect((await c.tratar("{}")).status).toBe(400);
    expect((await c.tratar(corpo({ link: '"><script>' }))).status).toBe(400);
  });
});

describe("a troca de e-mail não sai", () => {
  it("ATAQUE: responde sucesso, não manda nada e não gasta o teto de ninguém", async () => {
    const c = cena();
    for (let i = 0; i < 12; i++) {
      const r = await c.tratar(corpo({ tipo: "email_change" }));
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({});
    }
    expect(c.enviar).not.toHaveBeenCalled();
    expect([...c.contagem.keys()].filter((k) => /geral|comum/.test(k))).toEqual([]);
    // a plataforma vê a primeira e a décima, com a conta e sem endereço
    expect(c.avisar.mock.calls.map(([a]) => a.severity)).toEqual(["warning", "critical"]);
    expect(c.avisar.mock.calls[1]![0].message).toContain(`${CONTA} pediu`);
    expect(JSON.stringify(c.avisar.mock.calls)).not.toContain("@");
  });

  it("tipo desconhecido: não sai, quem pediu vê erro e a plataforma fica sabendo", async () => {
    const c = cena();
    expect(await erro(await c.tratar(corpo({ tipo: "reauthentication" })))).toBe(503);
    expect(await erro(await c.tratar(corpo({ tipo: "constructor" })))).toBe(503);
    expect(c.enviar).not.toHaveBeenCalled();
    expect(c.avisar).toHaveBeenCalledTimes(2);
  });
});

describe("o que sai", () => {
  it.each([
    [
      "recovery",
      "Redefinir a senha do Brizu",
      `https://brizu.exemplo.test/auth/senha-nova#${LINK}`,
    ],
    [
      "magiclink",
      "Seu acesso ao Brizu",
      `https://brizu.exemplo.test/auth/entrar-pelo-link#${LINK}`,
    ],
    [
      "signup",
      "Confirme seu e-mail no Brizu",
      `https://projeto.exemplo.test/auth/v1/verify?token=${LINK}&amp;type=signup&amp;redirect_to=https%3A%2F%2Fbrizu.exemplo.test%2Fauth%2Fcallback%3Fa%3D1%26b%3D2`,
    ],
    ["invite", "Você foi convidado para o Brizu", "&amp;type=invite&amp;"],
    ["password_changed_notification", "A senha do Brizu foi alterada", "acabou de ser alterada"],
  ])("%s: o modelo do repositório, preenchido", async (tipo, assunto, trecho) => {
    const c = cena();
    expect(await (await c.tratar(corpo({ tipo }))).json()).toEqual({});
    const envio = c.enviar.mock.calls[0]![0];
    expect(envio).toMatchObject({ to: DONA, subject: assunto });
    expect(envio.html).toContain(trecho);
    expect(envio.html).not.toContain("{{");
  });

  it("o aviso de e-mail trocado vai para o endereço antigo", async () => {
    const c = cena();
    await c.tratar(corpo({ tipo: "email_changed_notification", antigo: "antiga@exemplo.test" }));
    expect(c.enviar.mock.calls[0]![0].to).toBe("antiga@exemplo.test");
  });

  it("o endereço interno da conta do WhatsApp não recebe nada, e o aviso não vira erro", async () => {
    const c = cena();
    const email = "wa_5511900000000@dz23.local";
    const r = await c.tratar(corpo({ tipo: "password_changed_notification", email }));
    expect(await r.json()).toEqual({});
    expect(await erro(await c.tratar(corpo({ tipo: "recovery", email })))).toBe(422);
    expect(c.enviar).not.toHaveBeenCalled();
  });

  it("sem o link, não sai um e-mail com botão vazio", async () => {
    const c = cena();
    expect(await erro(await c.tratar(corpo({ link: "" })))).toBe(503);
    expect(c.enviar).not.toHaveBeenCalled();
  });
});

describe("a repetição do Auth", () => {
  it("o mesmo corpo vai com a mesma chave e não conta duas vezes", async () => {
    const c = cena();
    const mesmo = corpo();
    await c.tratar(mesmo);
    await c.tratar(mesmo);
    await c.tratar(corpo());
    expect(c.contagem.get("auth-email:geral-hora")).toBe(2);
    const chaves = c.enviar.mock.calls.map(([e]) => e.chaveDeIdempotencia);
    expect(chaves[0]).toBe(chaves[1]);
    expect(chaves[2]).not.toBe(chaves[0]);
  });
});

describe("os tetos", () => {
  it("ATAQUE: a repetição de um pedido que parou no teto não passa por fora dele", async () => {
    vi.stubEnv("EMAIL_DO_AUTH_POR_HORA", "1");
    const c = cena();
    await c.tratar(corpo());
    const barrado = corpo();
    for (let i = 0; i < 3; i++) expect(await erro(await c.tratar(barrado))).toBe(429);
    expect(c.enviar).toHaveBeenCalledTimes(1);
  });

  const comTeto = (hora: number) => vi.stubEnv("EMAIL_DO_AUTH_POR_HORA", String(hora));
  const cadastro = (i: number) =>
    corpo({ tipo: "signup", ip: `198.51.100.${i}`, email: `falso${i}@exemplo.test` });

  it("ATAQUE: cadastros falsos gastam a parte deles, e a dona ainda recebe o e-mail da senha", async () => {
    comTeto(10);
    const c = cena();
    const respostas = [];
    for (let i = 1; i <= 12; i++) respostas.push(await erro(await c.tratar(cadastro(i))));
    expect(respostas.filter((e) => e === undefined)).toHaveLength(7);
    expect(respostas.at(-1)).toBe(429);
    expect(await erro(await c.tratar(corpo()))).toBeUndefined();
    expect(c.enviar.mock.calls.at(-1)![0].to).toBe(DONA);
    const avisos = c.avisar.mock.calls.map(([a]) => a.chave);
    expect(avisos[0]).toBe("comum-hora:quase:2026-12-29T12");
    expect(avisos).toContain("comum-hora:cheio:2026-12-29T12");
  });

  it("ATAQUE: pedir a senha da dona em laço, de muitos lugares, não a tranca", async () => {
    const c = cena();
    for (let i = 1; i <= 60; i++) await c.tratar(corpo({ ip: `198.51.100.${i}` }));
    expect(await erro(await c.tratar(corpo({ ip: "192.0.2.1" })))).toBeUndefined();
  });

  it("o mesmo IP para no limite dele; o pedido do nosso servidor, não", async () => {
    const c = cena();
    for (let i = 0; i < LIMITES_POR_IP.curto.limite; i++) await c.tratar(corpo());
    expect(await erro(await c.tratar(corpo()))).toBe(429);
    for (let i = 0; i < 40; i++)
      expect(await erro(await c.tratar(corpo({ tipo: "magiclink" })))).toBeUndefined();
  });

  it("os avisos têm limite por conta, e passar dele não vira erro na tela", async () => {
    const c = cena();
    const aviso = () => c.tratar(corpo({ tipo: "password_changed_notification" }));
    for (let i = 0; i < AVISOS_POR_CONTA + 3; i++)
      expect(await erro(await aviso())).toBeUndefined();
    expect(c.enviar).toHaveBeenCalledTimes(AVISOS_POR_CONTA);
  });

  it("valores de fábrica: 1.000 por hora e 5.000 por dia, com 30% reservados", async () => {
    const c = cena();
    await c.tratar(cadastro(1));
    const limites = Object.fromEntries(c.limitar.mock.calls.map(([k, l]) => [k, l]));
    expect(limites).toMatchObject({
      "auth-email:comum-hora": 700,
      "auth-email:comum-dia": 3500,
      "auth-email:geral-hora": 1000,
      "auth-email:geral-dia": 5000,
    });
  });

  it("teto 0 para os envios, em vez de cair no valor de fábrica", async () => {
    comTeto(0);
    const c = cena();
    expect(await erro(await c.tratar(corpo()))).toBe(429);
    expect(c.enviar).not.toHaveBeenCalled();
  });

  it.each(["abc", "-5", "1e3", "99999999999", " "])(
    "teto inválido (%j): vale o de fábrica, e a senha nova continua saindo",
    async (valor) => {
      vi.stubEnv("EMAIL_DO_AUTH_POR_HORA", valor);
      const c = cena();
      expect(await erro(await c.tratar(corpo()))).toBeUndefined();
      expect(c.limitar.mock.calls.find(([k]) => k === "auth-email:geral-hora")![1]).toBe(1000);
    },
  );

  it("banco fora: nada sai sem contar", async () => {
    const c = cena({ limitar: async () => ({ allowed: false, count: 0, retryAfter: 60 }) });
    expect(await erro(await c.tratar(corpo()))).toBe(503);
    expect(c.enviar).not.toHaveBeenCalled();
  });
});

describe("quando o Resend falha", () => {
  it("recusa: quem pediu vê o erro, e a plataforma é avisada uma vez por hora", async () => {
    const c = cena({ enviar: async () => ({ ok: false, status: 429, error: "daily_quota" }) });
    expect(await erro(await c.tratar(corpo()))).toBe(503);
    expect(c.avisar.mock.calls[0]![0]).toMatchObject({
      kind: "auth_email.sem_envio",
      chave: "2026-12-29T12",
    });
  });

  it.each([
    ["sem resposta", undefined],
    ["erro do Resend", 500],
    ["a tentativa anterior ainda corre", 409],
  ])(
    "sem saber se saiu (%s): sucesso, para o link que chegar não estar morto",
    async (_c, status) => {
      const c = cena({ enviar: async () => ({ ok: false, error: "x", status }) });
      expect(await erro(await c.tratar(corpo()))).toBeUndefined();
      expect(c.avisar.mock.calls[0]![0].kind).toBe("auth_email.sem_resposta");
    },
  );

  it("a espera pelo Resend cabe nos 5 segundos do Auth", async () => {
    let agora = 0;
    const c = cena({ relogio: () => agora });
    c.limitar.mockImplementation(async () => {
      agora += 500;
      return { allowed: true, count: 1, retryAfter: 0 };
    });
    await c.tratar(corpo({ ip: null }));
    expect(c.enviar.mock.calls[0]![0].prazoMs).toBe(4500 - 3 * 500 - 300);
    agora = 0;
    c.limitar.mockImplementation(async () => {
      agora += 1300;
      return { allowed: true, count: 1, retryAfter: 0 };
    });
    expect(await erro(await c.tratar(corpo({ ip: null })))).toBe(503);
    expect(c.enviar).toHaveBeenCalledTimes(1);
  });
});

it("os pedidos que o Auth 2.197 fez no ensaio: só a troca de e-mail fica sem sair", async () => {
  // gravados por scripts/db/prova-gancho-de-email-no-auth.sh, com contas sintéticas
  const gravados = JSON.parse(
    readFileSync(join(__dirname, "../fixtures/pedidos-do-gancho-de-email.json"), "utf8"),
  ) as Array<{ user: { email: string }; email_data: { email_action_type: string } }>;
  const c = cena();
  for (const p of gravados) expect(await erro(await c.tratar(JSON.stringify(p)))).toBeUndefined();
  const tipos = gravados.map((p) => p.email_data.email_action_type);
  expect(tipos.toSorted()).toEqual([
    "email_change",
    "invite",
    "magiclink",
    "password_changed_notification",
    "recovery",
    "signup",
  ]);
  expect(c.enviar.mock.calls.map(([e]) => e.to)).toEqual(
    gravados
      .filter((p) => p.email_data.email_action_type !== "email_change")
      .map((p) => p.user.email),
  );
  // a troca gravada é a do ataque, com e-mail e senha no mesmo pedido: o endereço escolhido não recebe nada
  expect(JSON.stringify(gravados)).toContain("alvo-");
  expect(JSON.stringify(c.enviar.mock.calls)).not.toContain("alvo-");
});

it("nada de pessoa no log nem nas chaves do banco", async () => {
  const c = cena({ enviar: async () => ({ ok: false, status: 500 }) });
  for (const tipo of ["recovery", "signup", "email_change", "x_novo"])
    await c.tratar(corpo({ tipo }));
  const tudo = JSON.stringify([
    [...c.contagem.keys()],
    registro.warn.mock.calls,
    registro.error.mock.calls,
  ]);
  for (const dado of [DONA, CONTA, LINK, "123456", "203.0.113.7"]) expect(tudo).not.toContain(dado);
});
