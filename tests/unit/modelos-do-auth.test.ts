import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { MODELOS_DO_AUTH } from "../../scripts/email/modelos-do-auth";
import { CORES_CLARAS, CORES_ESCURAS } from "@/lib/email/layout";

/*
 * CONTRATO dos e-mails do Supabase Auth versionados em supabase/templates/:
 * batem com a fonte, são acessíveis (idioma, título, um h1, botão >= 44 px, link
 * com rótulo e endereço por extenso, modo escuro), só usam variáveis que o Auth
 * preenche naquele modelo e estão ligados no config.toml.
 */
const PASTA = "supabase/templates";
beforeAll(() => {
  if (process.env.GERAR_MODELOS !== "1") return;
  mkdirSync(PASTA, { recursive: true });
  for (const m of MODELOS_DO_AUTH) writeFileSync(join(PASTA, `${m.arquivo}.html`), m.html);
});
const ler = (caminho: string) => readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");

/** As variáveis que cada modelo usa (todas preenchidas pelo Auth naquele tipo). */
const VARIAVEIS: Record<string, string[]> = {
  confirmation: ["ConfirmationURL"],
  invite: ["ConfirmationURL"],
  recovery: ["SiteURL", "TokenHash"],
  magic_link: ["SiteURL", "Token", "TokenHash"],
  email_change: ["ConfirmationURL", "Email", "NewEmail"],
  password_changed: [],
  phone_changed: [],
  email_changed: [],
  identity_linked: [],
  mfa_factor_enrolled: [],
  mfa_factor_unenrolled: [],
};
/** Os links que abrem uma conta que já existe: a nossa página, com o link depois do #. Os outros confirmam ao abrir. */
const NOSSA_PAGINA: Record<string, string> = {
  recovery: "{{ .SiteURL }}/auth/senha-nova#{{ .TokenHash }}",
  magic_link: "{{ .SiteURL }}/auth/entrar-pelo-link#{{ .TokenHash }}",
};
/** Avisos do que já aconteceu: não têm link, e no config.toml ficam em `notification`. */
const AVISOS = [
  "password_changed",
  "phone_changed",
  "email_changed",
  "identity_linked",
  "mfa_factor_enrolled",
  "mfa_factor_unenrolled",
];

describe("modelos de e-mail do Auth", () => {
  it("há um modelo por tipo que o app dispara, sem arquivo sobrando", () => {
    expect(MODELOS_DO_AUTH.map((m) => m.tipo).sort()).toEqual(
      ["confirmation", "email_change", "invite", "magic_link", "recovery", ...AVISOS].sort(),
    );
    // só os modelos: o Auth envia apenas HTML, então não há versão em texto
    const modelos = readdirSync(PASTA).filter((f) => f.endsWith(".html"));
    expect(modelos.sort()).toEqual(MODELOS_DO_AUTH.map((m) => `${m.arquivo}.html`).sort());
  });

  for (const m of MODELOS_DO_AUTH) {
    describe(m.tipo, () => {
      it("os arquivos versionados batem com a fonte (GERAR_MODELOS=1 refaz)", () => {
        expect(ler(join(PASTA, `${m.arquivo}.html`))).toBe(m.html);
      });

      it("é acessível: idioma, título, um h1, botão com área de toque e endereço por extenso", () => {
        expect(m.html).toContain('<html lang="pt-BR">');
        expect(m.html).toMatch(/<title>[^<]{5,}<\/title>/);
        expect(m.html.match(/<h1\b/g)).toHaveLength(1);
        expect(m.html).toContain('name="viewport"');
        expect(m.html).toContain("@media (prefers-color-scheme: dark)");
        expect(m.html).not.toContain("<img");
        if (AVISOS.includes(m.tipo)) {
          expect(m.html).not.toContain("<a ");
          return;
        }
        const botao = /<a\b[^>]*>([^<]+)<\/a>/.exec(m.html)!;
        const respiro = Number(/padding:(\d+)px/.exec(botao[0])![1]);
        const linha = Number(/line-height:(\d+)px/.exec(botao[0])![1]);
        expect(2 * respiro + linha).toBeGreaterThanOrEqual(44);
        const link = NOSSA_PAGINA[m.tipo] ?? "{{ .ConfirmationURL }}";
        expect(botao[0]).toContain(`href="${link}"`);
        expect(botao[1]!.length).toBeGreaterThanOrEqual(8);
        expect(botao[1]).not.toMatch(/^(clique aqui|aqui|link)$/i);
        expect(m.html).toContain(`copie este endereço no navegador: ${link}`);
      });

      it("as cores de texto são só as da casca (contraste conferido nos dois modos)", () => {
        const permitidas: string[] = [
          ...Object.values(CORES_CLARAS),
          ...Object.values(CORES_ESCURAS),
        ];
        for (const [, cor] of m.html.matchAll(/(?<![-\w])color:\s*(#[0-9a-f]{6})/gi)) {
          expect(permitidas).toContain(cor);
        }
      });

      it("usa exatamente as variáveis do tipo, sem chaves soltas", () => {
        const usadas = [...m.html.matchAll(/\{\{\s*\.(\w+)\s*\}\}/g)].map((x) => x[1]!);
        expect([...new Set(usadas)].sort()).toEqual(VARIAVEIS[m.tipo]);
        // nada de "{{" que o modelo do Go não saiba ler
        expect(m.html.replace(/\{\{\s*\.\w+\s*\}\}/g, "")).not.toMatch(/\{\{|\}\}/);
      });

      it("diz o que fazer se não foi a pessoa", () => {
        // pelo endereço antigo "Esqueci minha senha" não abre mais a conta: o caminho é falar com a gente
        if (m.tipo === "email_changed") {
          expect(m.html).toMatch(
            /Se não foi você, abra o Brizu agora e escreva .* na página Contato/,
          );
          return;
        }
        expect(m.html).toMatch(
          AVISOS.includes(m.tipo)
            ? /Se não foi você, abra o Brizu agora, use “Esqueci minha senha”/
            : /ignore este e-mail/,
        );
      });

      it("está ligado no config.toml com o mesmo assunto", () => {
        const config = ler("supabase/config.toml");
        const secao = AVISOS.includes(m.tipo)
          ? `[auth.email.notification.${m.tipo}]\nenabled = true`
          : `[auth.email.template.${m.tipo}]`;
        expect(config).toContain(
          `${secao}\nsubject = "${m.assunto}"\ncontent_path = "./${PASTA}/${m.arquivo}.html"`,
        );
      });
    });
  }

  it("o link mágico traz o código (sem ele ninguém cadastra passkey) logo depois de 'digite este:'", () => {
    const magico = MODELOS_DO_AUTH.find((m) => m.tipo === "magic_link")!;
    expect(magico.assunto).toBe("Seu acesso ao Brizu");
    expect(magico.html.replace(/<[^>]+>/g, " ")).toMatch(/digite este:\s*\{\{ \.Token \}\}/);
  });
});
