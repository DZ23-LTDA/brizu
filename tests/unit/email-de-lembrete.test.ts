/**
 * E-mail de lembrete (R62, F2 da 3275): o texto (puro, com o relógio recebido por parâmetro), o envio
 * (remetente, links e cabeçalhos de saída em um toque) e a passagem de cabeçalhos pelo envio central.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  enviar: vi.fn(),
  linkDoHorario: vi.fn(),
  aviso: vi.fn(),
  de: "Brizu <avisos@brizu.test>" as string | undefined,
}));
vi.mock("@/lib/link-do-horario.server", () => ({
  criarLinkDoHorario: (...a: unknown[]) => estado.linkDoHorario(...a),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: (...a: unknown[]) => estado.aviso(...a),
    debug: vi.fn(),
  },
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: (...a: unknown[]) => estado.enviar(...a) }));
vi.mock("@/lib/config/publico", () => ({ origemDoSite: () => "https://brizu.test" }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (nome: string) => (nome === "EMAIL_FROM" ? estado.de : undefined),
}));

const { esc, montarEmailDeLembrete, umaLinha } = await import("@/lib/avisos/email-de-lembrete");
const { enderecoDoRemetente, enviarEmailDeLembrete, remetenteDaLoja, urlDeSaida } =
  await import("@/lib/avisos/email-de-lembrete.server");

const TOKEN = "a".repeat(64);
// 2026-12-30 17:00 UTC = 14:00 em São Paulo
const BASE = {
  tipo: "reminder_24h" as const,
  estabelecimento: "Estúdio Lua",
  servico: "Corte",
  profissional: "Ana",
  inicio: "2026-12-30T17:00:00Z",
  fuso: "America/Sao_Paulo",
  endereco: "Rua A, 10, Centro, Brasília",
  telefone: "(61) 99999-0000",
  nome: "Maria da Silva",
  agora: new Date("2026-12-29T17:00:00Z"),
  linkSair: `https://brizu.test/lembretes/sair/${TOKEN}`,
  linkGerir: "https://brizu.test/app",
};

describe("montarEmailDeLembrete", () => {
  it("24 h: assunto sem o serviço, primeiro nome, linhas, links e sem resposta", () => {
    const e = montarEmailDeLembrete(BASE);
    expect(e.subject).toBe("Lembrete: seu horário amanhã às 14:00 em Estúdio Lua");
    expect(e.subject).not.toContain("Corte");
    expect(e.text).toContain("Olá, Maria.");
    expect(e.text).not.toContain("Silva");
    expect(e.text).toContain("Serviço: Corte");
    expect(e.text).toContain("Profissional: Ana");
    expect(e.text).toContain("Quando: quarta-feira, 30/12 às 14:00");
    expect(e.text).toContain("Onde: Rua A, 10, Centro, Brasília");
    expect(e.text).toContain("pelo telefone (61) 99999-0000");
    expect(e.text).toContain(
      "Este endereço não recebe respostas. Para falar com o estabelecimento, use o telefone acima.",
    );
    expect(e.text).toContain(BASE.linkSair);
    expect(e.text).toContain(BASE.linkGerir);
    expect(e.html).toContain(`href="${BASE.linkSair}"`);
    expect(e.text + e.html).not.toContain("Perfil");
  });

  it("2 h: outro assunto, também sem o serviço", () => {
    const e = montarEmailDeLembrete({
      ...BASE,
      tipo: "reminder_2h",
      agora: new Date("2026-12-30T15:00:00Z"),
    });
    expect(e.subject).toBe("Daqui a pouco: seu horário às 14:00 em Estúdio Lua");
  });

  it("24 h que já não é amanhã (envio atrasado): vai a data, nunca 'amanhã' errado", () => {
    const e = montarEmailDeLembrete({ ...BASE, agora: new Date("2026-12-27T17:00:00Z") });
    expect(e.subject).toBe("Lembrete: seu horário em 30/12 às 14:00 em Estúdio Lua");
    const mesmoDia = montarEmailDeLembrete({ ...BASE, agora: new Date("2026-12-30T12:00:00Z") });
    expect(mesmoDia.subject).not.toContain("amanhã");
    // 02:30 UTC de 30/12 ainda é 29/12 à noite em São Paulo: amanhã é o dia 30 lá
    const noite = montarEmailDeLembrete({ ...BASE, agora: new Date("2026-12-30T02:30:00Z") });
    expect(noite.subject).toContain("amanhã");
  });

  it("linhas que faltam somem; sem telefone a última frase é só a primeira", () => {
    const e = montarEmailDeLembrete({
      ...BASE,
      profissional: null,
      endereco: "  ",
      telefone: null,
      nome: null,
      linkGerir: null,
    });
    expect(e.text).not.toContain("Profissional");
    expect(e.text).not.toContain("Onde");
    expect(e.text).not.toContain("telefone");
    expect(e.text).toContain("Olá.");
    expect(e.text).toContain("Este endereço não recebe respostas.");
    expect(e.text).toContain("Fale com o estabelecimento.");
    expect(e.text).not.toContain("Veja o seu horário");
    expect(e.html).not.toContain("Profissional");
  });

  it("a hora vem no fuso do estabelecimento; fuso fora do padrão cai em São Paulo", () => {
    expect(montarEmailDeLembrete({ ...BASE, fuso: "America/Manaus" }).text).toContain(
      "às 13:00 (horário de Manaus)",
    );
    expect(montarEmailDeLembrete({ ...BASE, fuso: "BRT" }).text).toContain("às 14:00");
    expect(montarEmailDeLembrete({ ...BASE, fuso: null }).text).toContain("às 14:00");
  });

  it("texto malicioso de cadastro: sem HTML, sem quebra de linha, sem virar link", () => {
    const e = montarEmailDeLembrete({
      ...BASE,
      estabelecimento: "Lua <a href=x>clique</a>\r\nBcc: x@y.z http://evil.com",
      servico: 'Corte www.evil.com & "cor"',
      profissional: "Ana golpe.com.br",
      nome: "<b>Maria</b>",
      telefone: "www.golpe.net",
    });
    expect(e.html).not.toContain("<a href=x>");
    expect(e.html).not.toContain("<b>Maria");
    expect(e.html).toContain("&lt;a href");
    expect(e.subject).not.toMatch(/[\r\n]/);
    for (const alvo of [
      "http://evil.com",
      "www.evil.com",
      "golpe.com.br",
      "x@y.z",
      "www.golpe.net",
    ]) {
      expect(e.text).not.toContain(alvo);
      expect(e.html).not.toContain(alvo);
      expect(e.subject).not.toContain(alvo);
    }
  });

  it("assunto com nomes enormes é cortado sem partir emoji", () => {
    const e = montarEmailDeLembrete({
      ...BASE,
      estabelecimento: "L".repeat(59) + "🌙🌙",
      servico: "S".repeat(400),
    });
    expect(e.subject.length).toBeLessThan(200);
    expect(e.subject.isWellFormed()).toBe(true);
    expect(remetenteDaLoja("L".repeat(59) + "🌙🌙", "avisos@brizu.test")!.isWellFormed()).toBe(
      true,
    );
  });

  it("é só operacional: nada de oferta nem convite", () => {
    const e = montarEmailDeLembrete(BASE);
    expect(e.text.toLowerCase()).not.toMatch(/promo|desconto|oferta|aproveite|indique/);
  });
});

describe("esc e umaLinha", () => {
  it("escapam e achatam", () => {
    expect(esc(`<a href="x">&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
    expect(umaLinha("a\r\nb\u2028c\u0000d   e")).toBe("a b c d e");
    expect(umaLinha("ab\u202ecd\u2066ef")).toBe("ab cd ef");
  });
});

describe("remetente", () => {
  it("o endereço sai do EMAIL_FROM; sem ele não há remetente (nunca um domínio alheio)", () => {
    expect(enderecoDoRemetente("Brizu <avisos@brizu.test>")).toBe("avisos@brizu.test");
    expect(enderecoDoRemetente("avisos@brizu.test")).toBe("avisos@brizu.test");
    expect(enderecoDoRemetente(undefined)).toBeNull();
    expect(enderecoDoRemetente("lixo sem endereço")).toBeNull();
    expect(remetenteDaLoja("Lua", undefined)).toBeNull();
  });

  it("o nome do estabelecimento vai limpo, curto e sem virar link", () => {
    expect(remetenteDaLoja("Estúdio Lua", "Brizu <avisos@brizu.test>")).toBe(
      "Estúdio Lua via Brizu <avisos@brizu.test>",
    );
    expect(remetenteDaLoja('Lua "X" <hack@x.com>, a;b', "avisos@brizu.test")).toBe(
      "Lua X hackx. com ab via Brizu <avisos@brizu.test>",
    );
    expect(remetenteDaLoja("   ", "avisos@brizu.test")).toBe("Brizu <avisos@brizu.test>");
    expect(remetenteDaLoja("N".repeat(200), "avisos@brizu.test")!.length).toBeLessThan(120);
  });
});

describe("enviarEmailDeLembrete", () => {
  const entrada = {
    tipo: "reminder_24h" as const,
    estabelecimento: BASE.estabelecimento,
    servico: BASE.servico,
    inicio: BASE.inicio,
    agora: BASE.agora,
    para: "maria@exemplo.com",
    token: TOKEN,
    temConta: true,
    appointmentId: "ag-1",
  };
  type Envio = Record<string, unknown> & { headers: Record<string, string> };
  const enviado = () => estado.enviar.mock.calls[0]![0] as Envio;

  beforeEach(() => {
    estado.enviar.mockReset();
    estado.enviar.mockResolvedValue({ ok: true, id: "e1" });
    estado.linkDoHorario.mockReset();
    estado.linkDoHorario.mockResolvedValue("https://brizu.test/horario#t=abc");
    estado.aviso.mockReset();
    estado.de = "Brizu <avisos@brizu.test>";
  });

  it("com conta: link do app, saída em um toque, sem resposta", async () => {
    await expect(enviarEmailDeLembrete(entrada)).resolves.toEqual({ ok: true, id: "e1" });
    const e = enviado();
    expect(e.to).toBe("maria@exemplo.com");
    expect(e.from).toBe("Estúdio Lua via Brizu <avisos@brizu.test>");
    expect(e.semResposta).toBe(true);
    expect(e.headers["List-Unsubscribe"]).toBe(`<https://brizu.test/lembretes/sair/${TOKEN}>`);
    expect(e.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(String(e.text)).toContain("https://brizu.test/app");
    expect(estado.linkDoHorario).not.toHaveBeenCalled();
  });

  it("sem conta: o link seguro do horário, nunca /app", async () => {
    await enviarEmailDeLembrete({ ...entrada, temConta: false });
    expect(estado.linkDoHorario).toHaveBeenCalledWith("ag-1", "https://brizu.test");
    expect(String(enviado().text)).toContain("https://brizu.test/horario#t=abc");
    expect(String(enviado().text)).not.toContain("brizu.test/app");
  });

  it("sem conta e sem link seguro: o e-mail sai sem link", async () => {
    estado.linkDoHorario.mockResolvedValue(null);
    await enviarEmailDeLembrete({ ...entrada, temConta: false });
    expect(String(enviado().text)).not.toContain("Veja o seu horário");
  });

  it("sem EMAIL_FROM não envia e avisa", async () => {
    estado.de = undefined;
    const r = await enviarEmailDeLembrete(entrada);
    expect(r.ok).toBe(false);
    expect(estado.enviar).not.toHaveBeenCalled();
    expect(estado.aviso).toHaveBeenCalledTimes(1);
  });

  it("falha do envio é devolvida, nunca engolida", async () => {
    estado.enviar.mockResolvedValue({ ok: false, error: "HTTP 500" });
    await expect(enviarEmailDeLembrete(entrada)).resolves.toEqual({ ok: false, error: "HTTP 500" });
  });

  it("urlDeSaida usa a origem do site", () => {
    expect(urlDeSaida(TOKEN)).toBe(`https://brizu.test/lembretes/sair/${TOKEN}`);
  });
});

describe("sendEmail passa os cabeçalhos ao Resend", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("headers entra no corpo; sem headers, o campo não existe", async () => {
    vi.resetModules();
    vi.doUnmock("@/lib/email/send.server");
    vi.doMock("@/lib/config/ambiente.server", () => ({
      ehProducao: () => false,
      lerAmbiente: (nome: string) =>
        nome === "RESEND_API_KEY"
          ? "re_teste"
          : nome === "EMAIL_REPLY_TO"
            ? "r@brizu.test"
            : undefined,
    }));
    const corpos: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        corpos.push(JSON.parse(init.body) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: "x" }), { status: 200 });
      }),
    );
    const { sendEmail } = await import("@/lib/email/send.server");
    await sendEmail({
      to: "a@b.co",
      subject: "s",
      text: "t",
      headers: { "List-Unsubscribe": "<https://x>" },
    });
    await sendEmail({ to: "a@b.co", subject: "s", text: "t" });
    await sendEmail({ to: "a@b.co", subject: "s", text: "t", semResposta: true });
    expect(corpos[0]!.headers).toEqual({ "List-Unsubscribe": "<https://x>" });
    expect("headers" in corpos[1]!).toBe(false);
    expect(corpos[1]!.reply_to).toBe("r@brizu.test");
    expect("reply_to" in corpos[2]!).toBe(false);
  });
});
