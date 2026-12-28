import { describe, expect, it } from "vitest";

import { CORES_CLARAS, CORES_ESCURAS } from "@/lib/email/layout";
import { renderTemplate, type TemplateName } from "@/lib/email/templates";
import { montarAvisoDePasskeyNova } from "@/lib/conta/passkeys-aviso.server";

/*
 * CONTRATO DOS E-MAILS que o Brizu manda: idioma, título, contraste nos modos claro
 * e escuro, botão com área de toque, link que diz para onde vai, versão em texto
 * puro e saudação sem lacuna. Quebrar uma regra aqui é regressão de acessibilidade.
 */

// ── contraste (WCAG 2.x) ────────────────────────────────────────────────────
function luminancia(hex: string): number {
  const canais = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * canais[0]! + 0.7152 * canais[1]! + 0.0722 * canais[2]!;
}
function contraste(a: string, b: string): number {
  const [x, y] = [luminancia(a), luminancia(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const NOMES_DE_EMAIL: TemplateName[] = [
  "welcome",
  "password-reset",
  "invite",
  "booking-confirmation",
  "billing-notice",
  "trial-notice",
  "review-reply",
  "notification",
];
const DADOS_COMPLETOS = {
  name: "Maria",
  link: "https://brizu.com.br/acao?x=1",
  message: "Sua fatura vence amanhã.",
  amount: "R$ 99,00",
  shopName: "Studio Bela",
  when: "10/12 às 14:30",
};
const LINKS_VAGOS = /^(aqui|clique aqui|clique|link|ver|abrir|acessar)$/i;

function conferirEmail(html: string, text: string, rotulo: string) {
  expect(html, `${rotulo}: idioma`).toContain('<html lang="pt-BR">');
  expect(html, `${rotulo}: título`).toMatch(/<title>[^<]{3,}<\/title>/);
  expect(html, `${rotulo}: viewport`).toContain('name="viewport"');
  expect(html.match(/<h1\b/g)?.length, `${rotulo}: um título de página`).toBe(1);
  for (const lixo of ["undefined", "null", "NaN", "[object"]) {
    expect(html, `${rotulo}: ${lixo} no HTML`).not.toContain(lixo);
    expect(text, `${rotulo}: ${lixo} no texto`).not.toContain(lixo);
  }
  expect(text, `${rotulo}: o texto puro não leva marcação`).not.toMatch(/<[a-z][^>]*>/i);
  expect(text.trim().length, `${rotulo}: texto puro vazio`).toBeGreaterThan(20);

  // todo link: https, rótulo que diz para onde vai e o endereço por extenso depois dele
  for (const m of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)) {
    const href = m[1]!.replace(/&amp;/g, "&");
    const rotuloDoLink = m[2]!.trim();
    expect(href, `${rotulo}: link seguro`).toMatch(/^https:\/\//);
    expect(rotuloDoLink.length, `${rotulo}: rótulo do link curto demais`).toBeGreaterThanOrEqual(8);
    expect(rotuloDoLink, `${rotulo}: link vago`).not.toMatch(LINKS_VAGOS);
    // botão: área de toque de 44 px ou mais (respiro vertical + altura da linha)
    const [, respiro] = m[0].match(/padding:(\d+)px/) ?? [];
    const [, linha] = m[0].match(/line-height:(\d+)px/) ?? [];
    expect(2 * Number(respiro) + Number(linha), `${rotulo}: área de toque`).toBeGreaterThanOrEqual(
      44,
    );
    expect(html, `${rotulo}: endereço por extenso`).toContain(`copie este endereço`);
    expect(html.replace(/&amp;/g, "&"), `${rotulo}: endereço por extenso`).toContain(`${href}</p>`);
    expect(text, `${rotulo}: o link no texto puro`).toContain(href);
  }

  // imagens: nenhuma carrega sentido; se houver, tem de ter alt
  for (const img of html.match(/<img\b[^>]*>/g) ?? []) {
    expect(img, `${rotulo}: imagem sem alt`).toMatch(/\balt="/);
  }
  // contraste AA de cada cor de texto em linha sobre o fundo claro (o botão tem o seu par)
  const semBotao = html.replace(/<a\b[^>]*>/g, "");
  const cores = new Set(
    [...semBotao.matchAll(/(?<![-\w])color:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]!),
  );
  expect(cores.size, `${rotulo}: sem cores declaradas`).toBeGreaterThan(0);
  const escuras: string[] = Object.values(CORES_ESCURAS);
  for (const cor of cores) {
    if (escuras.includes(cor) && cor !== CORES_CLARAS.texto) continue; // bloco do modo escuro
    expect(
      contraste(cor, CORES_CLARAS.fundo),
      `${rotulo}: contraste de ${cor}`,
    ).toBeGreaterThanOrEqual(4.5);
  }
  // modo escuro: cada elemento com cor em linha tem a classe que o bloco escuro repinta
  expect(html, `${rotulo}: modo escuro`).toContain("@media (prefers-color-scheme: dark)");
  for (const tag of semBotao.match(
    /<(?!a\b)[a-z0-9]+\b[^>]*style="[^"]*(?<![-\w])color:[^"]*"[^>]*>/g,
  ) ?? []) {
    expect(tag, `${rotulo}: elemento que não muda no modo escuro`).toMatch(
      /class="(texto|apoio|botao)"/,
    );
  }
}

describe("contraste das cores do e-mail, nos dois modos", () => {
  for (const [modo, c] of [
    ["claro", CORES_CLARAS],
    ["escuro", CORES_ESCURAS],
  ] as const) {
    it.each([
      ["texto", c.texto, c.fundo],
      ["apoio", c.apoio, c.fundo],
      ["link", c.link, c.fundo],
      ["botão", c.textoDoBotao, c.fundoDoBotao],
    ])(`${modo}: %s tem 4,5:1 ou mais`, (_nome, cor, fundo) => {
      expect(contraste(cor, fundo)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe("e-mails HTML (modelos)", () => {
  for (const nome of NOMES_DE_EMAIL) {
    it(`${nome}: completo cumpre o contrato`, () => {
      const { subject, html, text } = renderTemplate(nome, DADOS_COMPLETOS);
      expect(subject.length).toBeGreaterThan(3);
      expect(subject).not.toMatch(/&(amp|lt|gt|quot|#039);/);
      conferirEmail(html, text, nome);
    });

    it(`${nome}: sem nenhum dado também sai sem lacuna nem "olá olá"`, () => {
      const { html, text } = renderTemplate(nome, {});
      conferirEmail(html, text, `${nome} (vazio)`);
      expect(`${html}\n${text}`).not.toMatch(/olá,? olá|, olá!|Olá ,|Olá !/i);
    });
  }

  it("a saudação com nome é 'Olá, Maria!' e sem nome é 'Olá!'", () => {
    expect(renderTemplate("booking-confirmation", { name: "Maria" }).text).toContain("Olá, Maria!");
    expect(renderTemplate("booking-confirmation", {}).text).toMatch(/^Olá! /m);
  });

  it("o endereço do link é escapado no atributo e aparece sem escape na linha por extenso", () => {
    const { html } = renderTemplate("welcome", { link: "https://brizu.com.br/a?x=1&y=2" });
    expect(html).toContain('href="https://brizu.com.br/a?x=1&amp;y=2"');
    expect(html).toContain("copie este endereço no navegador: https://brizu.com.br/a?x=1&amp;y=2");
    expect(html).not.toMatch(/&amp;amp;/);
  });

  it("campo dinâmico é escapado e link fora do domínio do Brizu some", () => {
    const { html, text } = renderTemplate("invite", {
      shopName: '<a href="https://phish.tld">Confirme aqui</a>',
      link: "https://phish.tld/entrar",
    });
    expect(html).not.toContain("phish.tld/entrar");
    expect(text).not.toContain("phish.tld/entrar");
    expect(html).not.toContain('<a href="https://phish.tld">');
    expect(html).toContain("&lt;a href=");
  });

  it("o e-mail de senha diz o que fazer se a pessoa não pediu", () => {
    const { text } = renderTemplate("password-reset", { link: DADOS_COMPLETOS.link });
    expect(text).toMatch(/Se você não pediu, ignore este e-mail/);
  });

  it("escreve 'e-mail' (nunca 'email') nos textos novos", () => {
    for (const nome of NOMES_DE_EMAIL) {
      expect(renderTemplate(nome, DADOS_COMPLETOS).text).not.toMatch(/\bemail\b/i);
    }
  });
});

describe("aviso de passkey nova (e-mail)", () => {
  const aviso = montarAvisoDePasskeyNova("Celular da Ana", "https://brizu.com.br");

  it("cumpre o contrato de HTML acessível", () => {
    conferirEmail(aviso.html, aviso.texto, "aviso de passkey");
  });

  it("diz o que aconteceu, o que fazer se foi a pessoa e se não foi", () => {
    expect(aviso.texto).toContain("Celular da Ana");
    expect(aviso.texto).toContain("Se foi você, não precisa fazer nada.");
    expect(aviso.texto).toContain("Se não foi você");
    expect(aviso.texto).toContain("https://brizu.com.br/login");
  });
});

describe("assunto e resposta vazia", () => {
  it("sem o texto da resposta, o e-mail não inventa uma em nome da loja", () => {
    const { text, html } = renderTemplate("review-reply", { shopName: "Studio", message: "  " });
    expect(text).toContain("Studio respondeu sua avaliação.");
    expect(html).not.toContain("<blockquote");
    expect(text).not.toContain('"');
  });

  it("o assunto não leva quebra de linha nem corta um caractere no meio", () => {
    const convite = renderTemplate("invite", { shopName: "Studio\r\nBcc: x@y.z" });
    expect(convite.subject).not.toMatch(/[\r\n]/);
    const aviso = renderTemplate("notification", { message: "a".repeat(59) + "💈 fim" });
    expect(Array.from(aviso.subject)).toHaveLength(60);
    expect(aviso.subject.endsWith("💈")).toBe(true);
  });
});
